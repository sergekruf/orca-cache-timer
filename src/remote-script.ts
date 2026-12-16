// Скрипт, который воркер запускает на удалённом сервере Orca: `ssh <хост> python3 -`.
// Он только читает базу сессий Orca (read-only) и хвосты логов агентов и печатает один JSON:
// открытые чаты с родными id и лишь те строки логов, по которым считается кэш.
// Python, потому что Node на сервере может не быть, а python3 есть почти везде.
export const REMOTE_SCRIPT = String.raw`
import glob, json, os, re, sqlite3, subprocess, sys

HOME = os.path.expanduser('~')
ID = re.compile(r'^[A-Za-z0-9_-]{8,}$')
KEEP = 80

QUERY = """
select r.session_id, r.adopted_native_id,
       json_extract(r.record_json, '$.provider'),
       json_extract(r.record_json, '$.options.model'),
       json_extract(r.record_json, '$.conversationName'),
       json_extract(r.record_json, '$.location.workspaceId'),
       json_extract(r.record_json, '$.accountHome.path'),
       json_extract(r.record_json, '$.updatedAt'),
       json_extract(r.record_json, '$.lastTurn.state')
from agent_session_records r
where r.session_id in (select session_id from agent_session_tabs)"""


def dump(value):
    return json.dumps(value, ensure_ascii=False, separators=(',', ':'))


def tail(path, want):
    with open(path, 'rb') as f:
        f.seek(0, 2)
        size = f.tell()
        length = min(size, want)
        f.seek(size - length)
        lines = f.read(length).decode('utf-8', 'replace').split('\n')
    if length < size:
        lines = lines[1:]
    return lines


def claude_lines(path):
    size = os.path.getsize(path)
    rows = []
    for want in (512 * 1024, 4 * 1024 * 1024, 32 * 1024 * 1024):
        rows = []
        wrote = False
        for line in tail(path, want):
            if '"usage"' not in line or '"assistant"' not in line:
                continue
            try:
                row = json.loads(line)
            except ValueError:
                continue
            message = row.get('message') or {}
            usage = message.get('usage') or {}
            if row.get('type') != 'assistant' or not isinstance(usage, dict):
                continue
            keep = {k: usage.get(k) for k in ('input_tokens', 'cache_read_input_tokens',
                                              'cache_creation_input_tokens', 'cache_creation')
                    if k in usage}
            wrote = wrote or (usage.get('cache_creation_input_tokens') or 0) > 0
            rows.append(dump({'type': 'assistant', 'isSidechain': row.get('isSidechain', False),
                              'timestamp': row.get('timestamp'),
                              'message': {'model': message.get('model'), 'usage': keep}}))
        if wrote or want >= size:
            break
    return rows[-KEEP:]


def codex_lines(path):
    size = os.path.getsize(path)
    rows = []
    for want in (512 * 1024, 8 * 1024 * 1024):
        rows = []
        for line in tail(path, want):
            if 'token_' not in line and '"turn_context"' not in line:
                continue
            try:
                row = json.loads(line)
            except ValueError:
                continue
            payload = row.get('payload') or {}
            info = payload.get('info') or {}
            rows.append(dump({'timestamp': row.get('timestamp'), 'type': row.get('type'),
                              'payload': {'type': payload.get('type'), 'model': payload.get('model'),
                                          'usage': payload.get('usage'),
                                          'info': {'last_token_usage': info.get('last_token_usage')}}}))
        if any('token_' in r for r in rows) or want >= size:
            break
    return rows[-KEEP:]


def dsh_lines(path):
    text = subprocess.run(['zstd', '-dc', path], capture_output=True, timeout=20, check=True).stdout
    rows = []
    for line in text.decode('utf-8', 'replace').split('\n'):
        if not (line.startswith('{"type":"request/context"') or line.startswith('{"type":"assistant/message"')):
            continue
        try:
            row = json.loads(line)
        except ValueError:
            continue
        data = row.get('data') or {}
        usage = data.get('usage') or (data.get('message') or {}).get('usage') or row.get('usage')
        rows.append(dump({'type': row.get('type'), 'time': row.get('time'),
                          'data': {'model': data.get('model'), 'usage': usage}}))
    return rows[-KEEP:]


def locate(agent, native, home):
    if agent == 'claude':
        found = glob.glob(os.path.join(home or HOME + '/.claude', 'projects', '*', native + '.jsonl'))
    elif agent == 'codex':
        found = glob.glob(os.path.join(home or HOME + '/.codex', 'sessions', '*', '*', '*',
                                       'rollout-*-' + native + '.jsonl'))
    elif agent == 'dsh':
        root = os.path.join(home or HOME + '/.dsh', 'sessions', '*')
        found = (glob.glob(os.path.join(root, native, 'session.v4.jsonl.zstd'))
                 + glob.glob(os.path.join(root, 'session-' + native, 'session.v4.jsonl.zstd')))
    else:
        return None
    return found[0] if found else None


READERS = {'claude': claude_lines, 'codex': codex_lines, 'dsh': dsh_lines}


def main():
    db = next((p for p in (HOME + '/.orca/agent-session-domain.db',
                           HOME + '/.config/orca/agent-session-domain.db') if os.path.exists(p)), None)
    if not db:
        print(dump({'error': 'база сессий Orca на сервере не найдена'}))
        return
    conn = sqlite3.connect('file:' + db + '?mode=ro', uri=True)
    try:
        records = conn.execute(QUERY).fetchall()
    finally:
        conn.close()
    sessions = []
    for sid, native, agent, model, title, workspace, home, updated, turn in records:
        item = {'sessionId': sid, 'nativeId': native, 'agent': agent, 'model': model, 'title': title,
                'workspaceId': workspace, 'updatedAt': updated, 'turn': turn, 'lines': None, 'note': None}
        if not native or not ID.match(native):
            item['note'] = 'агент ещё не начал сессию'
        elif agent not in READERS:
            item['note'] = 'логи этого агента не поддерживаются'
        else:
            path = locate(agent, native, home)
            if not path:
                item['note'] = 'файл лога не найден'
            else:
                try:
                    item['lines'] = READERS[agent](path)
                except Exception as error:
                    item['note'] = 'лог не прочитан: ' + str(error)[:200]
        sessions.append(item)
    print(dump({'sessions': sessions}))


main()
`

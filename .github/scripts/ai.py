"""AI 캐릭터 메시지 · 편지 · 답글 · 기억 만들기 (GitHub Actions에서 실행)

  python ai.py chat   --out p.json                 # 내가 보낸 메시지에 답장
  python ai.py letter [--date D] [--force] --out p.json   # 오늘의 편지 (하루 한 통)
  python ai.py reply  --date D --out p.json        # 편지에 단 내 답장에 답글
  python ai.py memory --out p.json                 # 기억 지금 바로 다시 정리
  python ai.py apply  p.json                       # 만든 결과를 최신 data/chat.json 에 덧붙임 (두 번 해도 같음)

필요한 Secret: GEMINI_API_KEY (서브 키 GEMINI_API_KEY_2 ~ _4 는 있으면 한도 찰 때 차례로), VAULT_KEY
공개 저장소의 Actions 기록은 누구나 볼 수 있으니 대화 내용은 절대 print 하지 않음.
"""
import argparse
import base64
import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

from cryptography.hazmat.primitives.ciphers.aead import AESGCM

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
STORE = 'data/chat.json'
CONFIG = 'data/config.json'
ARCHIVE = 'data/archive/'
KEEP_DAYS = 90
TXT = 'ENC1.'

# ---------------------------------------------------------------- 암호화 (core.js 와 같은 방식)
#   파일 내용 = "ENC1." + base64( iv 12바이트 + AES-256-GCM 암호문 )


def _aes():
    k = ''.join((os.environ.get('VAULT_KEY') or '').split())
    if not k:
        sys.exit('VAULT_KEY 가 없어요. 저장소 Settings → Secrets and variables → Actions 에 넣어 주세요.')
    raw = base64.b64decode(k + '=' * (-len(k) % 4))
    if len(raw) != 32:
        sys.exit('VAULT_KEY 모양이 틀려요 (설정 화면에서 만든 열쇠를 그대로 넣어 주세요).')
    return AESGCM(raw)


def seal(data: bytes) -> str:
    iv = os.urandom(12)
    return TXT + base64.b64encode(iv + _aes().encrypt(iv, data, None)).decode()


def unseal(text: str) -> bytes:
    text = text.strip()
    if not text.startswith(TXT):
        return text.encode()          # 아직 안 잠긴 파일 (처음 한 번)
    raw = base64.b64decode(text[len(TXT):])
    return _aes().decrypt(raw[:12], raw[12:], None)


def path(p):
    return os.path.join(ROOT, p)


def load(p, fallback):
    try:
        with open(path(p), encoding='utf-8') as f:
            return json.loads(unseal(f.read()).decode('utf-8'))
    except FileNotFoundError:
        return fallback


def write(p, data):
    os.makedirs(os.path.dirname(path(p)), exist_ok=True)
    with open(path(p), 'w', encoding='utf-8') as f:
        f.write(seal(json.dumps(data, ensure_ascii=False, indent=1).encode('utf-8')))


def write_plain(p, data):        # 패치 파일 (러너 임시 폴더, 저장소에 안 올라감)
    with open(p, 'w', encoding='utf-8') as f:
        json.dump(data, f, ensure_ascii=False)


# ---------------------------------------------------------------- 시간
TZ = ZoneInfo('Asia/Seoul')
WEEK = '월화수목금토일'


def now():
    return datetime.now(TZ)


def stamp(t=None):
    return (t or now()).isoformat(timespec='seconds')


def new_id(prefix):
    return prefix + format(int(time.time() * 1000), 'x') + os.urandom(2).hex()


def letter_day(t=None):
    """새벽 5시 전은 아직 '어제' 밤"""
    return ((t or now()) - timedelta(hours=5)).strftime('%Y-%m-%d')


def date_label(day):
    d = datetime.strptime(day, '%Y-%m-%d')
    return f'{d.year}년 {d.month}월 {d.day}일 {WEEK[d.weekday()]}요일'


def clip(s, n):
    s = (s or '').strip()
    return s if len(s) <= n else s[:n] + '…'


# ---------------------------------------------------------------- 설정 (data/config.json — 설정 화면에서 고침)
DEFAULTS = {
    'ai_name': 'AI', 'user_name': '나', 'timezone': 'Asia/Seoul',
    'prompt': {},
    'models': {'main': [], 'light': []},
    'think': {'chat': 'high', 'letter': 'high'},
    'temperature': 0.95,
    'max_bubbles': 4,
    'one_sentence': False,
    'no_period': True,
    'auto_status': True,
    'push_preview': True,
    'proactive': False,          # 선톡 켜기
    'proactive_per_day': 2,      # 하루 최대
    'proactive_gap': 3,          # 마지막 대화 뒤 최소 몇 시간
    'quiet_start': 1,            # 조용한 시간 (이 시각부터)
    'quiet_end': 8,              #            (이 시각 전까지)
    'question': True,            # 오늘의 질문
    'question_hour': 21,         # 질문이 오는 시각
    'max_chat_replies_per_day': 60,
    'max_letter_replies': 5,
    'memory_every': 40,
    'memory_chars': 600,
    'history': 30,
    'history_days': 3,
}


def C(cfg, k):
    v = cfg.get(k)
    return DEFAULTS[k] if v in (None, '', []) else v


def P(cfg, k, d=''):
    return str((cfg.get('prompt') or {}).get(k) or d).strip()


def models(cfg, kind):
    m = (cfg.get('models') or {})
    out = [x.strip() for x in (m.get(kind) or []) + (m.get('light') if kind == 'main' else m.get('main') or []) if x and x.strip()]
    out = list(dict.fromkeys(out))
    if not out:
        sys.exit('설정 → AI 에 모델 이름을 한 줄 이상 넣어 주세요.')
    return out


def think(cfg, kind):
    v = str((cfg.get('think') or {}).get(kind) or 'high').lower()
    return v if v in ('off', 'low', 'medium', 'high') else 'high'


OOC = []
OOC_RE = re.compile(r'\*\s*OOC\s*[:：]\s*([\s\S]*?)\s*\*', re.I)

PROMPT_PARTS = [('character', ''), ('user', '{user}에 대해'), ('examples', '말투 예시'), ('rules', '절대 규칙')]


JOSA = [('이(가)', '이', '가'), ('은(는)', '은', '는'), ('을(를)', '을', '를'), ('와(과)', '과', '와'), ('아(야)', '아', '야')]


def fix_josa(s):
    """하루이(가) → 하루가, 지민이(가) → 지민이 (받침 따라)"""
    for pat, yes, no in JOSA:
        s = re.sub(r'([가-힣])' + re.escape(pat),
                   lambda m: m.group(1) + (yes if (ord(m.group(1)) - 0xAC00) % 28 else no), s)
    return s


def names(cfg, s):
    return fix_josa(s.replace('{ai}', C(cfg, 'ai_name')).replace('{user}', C(cfg, 'user_name')))


def system_prompt(cfg):
    parts = []
    for k, title in PROMPT_PARTS:
        v = P(cfg, k)
        if v:
            parts.append((names(cfg, title) + '\n' if title else '') + names(cfg, v))
    parts.append(names(cfg, '형식 규칙\n- 지금은 {ai}이(가) {user}와(과) 휴대폰 메신저로 대화하는 상황이야.\n'
                       '- 행동 묘사(*…*, (웃음) 같은 괄호)는 쓰지 말고, 실제로 보낼 말만 써.\n'
                       '- 아래 [대화] 안의 [시각] 표시는 참고용이야. 답에는 시각을 붙이지 마.'))
    if OOC:
        parts.append(names(cfg, '{user}의 지시 (OOC · 대화 밖에서 남긴 지시. 여기에 대답하거나 언급하지 말고, 모든 답에 그대로 따를 것. 서로 겹치면 나중 것 우선)\n')
                     + '\n'.join(f'- {t}' for t in OOC))
    return '\n\n'.join(parts)


# ---------------------------------------------------------------- Gemini 호출 (모델 차례로 · 키 차례로)
# VERTEX_API_KEY(_2): 구글 클라우드 Vertex AI 키 (있으면 먼저 씀 · 클라우드 무료 크레딧으로 결제됨)
# GEMINI_API_KEY(_2~_4): Google AI Studio 키 (Vertex 가 없거나 막히면 차례로)
KEY_NAMES = ['VERTEX_API_KEY', 'VERTEX_API_KEY_2', 'GEMINI_API_KEY', 'GEMINI_API_KEY_2', 'GEMINI_API_KEY_3', 'GEMINI_API_KEY_4']


def endpoint(name, model):
    if name.startswith('VERTEX'):
        return f'https://aiplatform.googleapis.com/v1/publishers/google/models/{model}:generateContent'
    return f'https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent'
SAFETY = [{'category': c, 'threshold': 'BLOCK_ONLY_HIGH'} for c in (
    'HARM_CATEGORY_HARASSMENT', 'HARM_CATEGORY_HATE_SPEECH', 'HARM_CATEGORY_DANGEROUS_CONTENT', 'HARM_CATEGORY_SEXUALLY_EXPLICIT')]
SPENT = set()
NO_THINK = set()


def api_keys():
    out = []
    for n in KEY_NAMES:
        k = os.environ.get(n, '').strip()
        if k and k not in [x for _, x in out]:
            out.append((n, k))
    return out


# ---------------------------------------------------------------- Claude (모델 이름이 claude- 로 시작하면)
#   Secret ANTHROPIC_API_KEY 필요 (platform.claude.com 에서 만든 키 · 쓴 만큼 결제)
FALLBACK_OK = ('claude-fable-5-2', 'claude-fable-5-1', 'claude-opus-5-5', 'claude-opus-5', 'claude-sonnet-5-5')
NO_EFFORT = ('claude-haiku-4-5', 'claude-sonnet-4-5', 'claude-3')


def claude(model, system, prompt, think_level='high', images=None):
    """Claude 한 번 부르기 → 글자. 안 되면 RuntimeError (이유만, 대화 내용은 안 담음)"""
    import anthropic
    if not os.environ.get('ANTHROPIC_API_KEY', '').strip():
        raise RuntimeError('ANTHROPIC_API_KEY 가 없어요')
    client = anthropic.Anthropic()                      # ANTHROPIC_API_KEY 를 읽음
    content = [{'type': 'image', 'source': {'type': 'base64', 'media_type': m, 'data': d}} for m, d in images or []]
    content.append({'type': 'text', 'text': prompt})
    req = dict(model=model, max_tokens=16000, system=system, messages=[{'role': 'user', 'content': content}])
    if not model.startswith(NO_EFFORT):                 # 생각 단계 → effort (끄기는 가장 낮게)
        req['output_config'] = {'effort': {'off': 'low', 'low': 'low', 'medium': 'medium'}.get(think_level, 'high')}
    try:
        if model in FALLBACK_OK:                        # 안전 거절이면 서버가 다른 모델로 이어서 답함
            resp = client.beta.messages.create(betas=['server-side-fallback-2026-07-01'], fallbacks='default', **req)
        else:
            resp = client.messages.create(**req)
    except anthropic.AuthenticationError:
        raise RuntimeError('ANTHROPIC_API_KEY 가 틀렸어요')
    except anthropic.PermissionDeniedError:
        raise RuntimeError('이 키로는 이 모델을 못 써요 (403)')
    except anthropic.NotFoundError:
        raise RuntimeError('모델 이름이 틀렸어요 (404)')
    except anthropic.RateLimitError:
        raise RuntimeError('한도 초과 (429) — 잠시 뒤 다시')
    except anthropic.BadRequestError as e:
        raise RuntimeError(f'요청 오류 (400) {str(e.message)[:200]}')   # 크레딧 부족도 여기로 옴
    except anthropic.APIStatusError as e:
        raise RuntimeError(f'서버 오류 ({e.status_code})')
    except anthropic.APIConnectionError:
        raise RuntimeError('연결 실패')
    if resp.stop_reason == 'refusal':
        raise RuntimeError('안전 정책으로 답을 거절했어요')
    text = ''.join(b.text for b in resp.content if b.type == 'text').strip()
    if not text:
        raise RuntimeError(f'빈 응답 ({resp.stop_reason})')
    return text, getattr(resp, 'model', model) or model


def gemini(model_list, system, prompt, max_tokens=4096, temperature=0.95, think_level='high', images=None):
    """위 모델부터 써 봄. claude- 는 Claude 로, 나머지는 Gemini 로.
    Gemini: 한도(429)면 다음 키, 모델 이름이 틀렸거나(404) 막히면 다음 모델"""
    if os.environ.get('AI_MOCK'):       # 테스트용: 실제 호출 없이
        return os.environ['AI_MOCK'], 'mock'
    errors = []
    keys = None
    body = {
        'systemInstruction': {'parts': [{'text': system}]},
        'contents': [{'role': 'user', 'parts': [{'text': prompt}] + [{'inlineData': {'mimeType': m, 'data': d}} for m, d in images or []]}],
        'generationConfig': {'temperature': temperature, 'maxOutputTokens': max_tokens},
        'safetySettings': SAFETY,
    }
    for model in model_list:
        if model.startswith('claude'):
            try:
                text, used = claude(model, system, prompt, think_level, images)
                print(f'[모델] {used} · ANTHROPIC_API_KEY')
                return text, used
            except RuntimeError as e:
                errors.append(f'{model} · ANTHROPIC_API_KEY: {e}')
                print(f'[Claude] {model} → {e}')
                continue
        if keys is None:
            keys = api_keys()
        if not keys:
            errors.append(f'{model}: GEMINI_API_KEY (또는 VERTEX_API_KEY) 가 없어요')
            continue
        skip = False
        body['generationConfig'].pop('thinkingConfig', None)
        if think_level != 'off' and model not in NO_THINK:
            body['generationConfig']['thinkingConfig'] = {'thinkingLevel': think_level}
        for name, key in keys:
            if skip:
                break
            if (name, model) in SPENT:
                continue
            for attempt in range(3):
                req = urllib.request.Request(
                    endpoint(name, model),
                    data=json.dumps(body).encode(), method='POST',
                    headers={'Content-Type': 'application/json', 'x-goog-api-key': key})
                try:
                    with urllib.request.urlopen(req, timeout=180) as r:
                        data = json.load(r)
                    cand = (data.get('candidates') or [{}])[0]
                    text = ''.join(p.get('text', '') for p in (cand.get('content') or {}).get('parts') or [] if not p.get('thought')).strip()
                    if text:
                        print(f'[모델] {model} · {name}')
                        return text, model
                    errors.append(f'{model} · {name}: 빈 응답 ({cand.get("finishReason") or data.get("promptFeedback")})')
                    skip = True
                    break
                except urllib.error.HTTPError as e:
                    msg = e.read().decode(errors='replace')[:300]
                    errors.append(f'{model} · {name}: HTTP {e.code} {msg}')
                    if e.code == 400 and 'thinkingConfig' in body['generationConfig'] and 'think' in msg.lower():
                        del body['generationConfig']['thinkingConfig']      # 이 모델은 thinkingLevel 을 모름 → 빼고 다시
                        NO_THINK.add(model)
                        continue
                    if e.code == 400 and 'api key' in msg.lower():
                        SPENT.add((name, model))
                        break
                    if e.code in (400, 404) and name.startswith('VERTEX'):
                        SPENT.add((name, model))                              # Vertex 에 없는 모델 → AI Studio 키로 한 번 더
                        break
                    if e.code in (400, 404):
                        skip = True
                        break
                    if e.code == 429:
                        if attempt == 0 and 'per day' not in msg.lower() and 'PerDay' not in msg:
                            time.sleep(20)          # 분당 한도 → 잠깐 쉬고 한 번 더
                            continue
                        SPENT.add((name, model))
                        print(f'[한도] {name} · {model} → 다음 키')
                        break
                    if e.code in (500, 503) and attempt == 0:
                        time.sleep(8)
                        continue
                    if e.code in (500, 503):
                        skip = True
                        break
                    if e.code in (401, 403):
                        SPENT.add((name, model))
                    break
                except Exception as e:
                    errors.append(f'{model} · {name}: {type(e).__name__}')
                    break
    sys.exit('AI 호출 실패\n' + '\n'.join(errors))


# ---------------------------------------------------------------- 저장소 읽기
def load_store():
    s = load(STORE, {}) or {}
    s.setdefault('chat', [])
    s.setdefault('letters', {})
    s.setdefault('memory', {'summary': '', 'upto': ''})
    OOC[:] = [m.strip() for r in s['chat'] if r.get('from') == 'me'
              for m in OOC_RE.findall(str(r.get('text') or '')) if m.strip()]
    view = []                       # AI 에게 보여 줄 땐 OOC 를 뺀 대화 (지시만 있던 메시지는 없는 걸로)
    for r in s['chat']:
        t = re.sub(r'[ \t]{2,}', ' ', OOC_RE.sub(' ', str(r.get('text') or ''))).strip()
        if r.get('from') == 'me' and not t and not r.get('img'):
            continue
        view.append(dict(r, text=t))
    s['view'] = view
    return s


def who(cfg, r):
    return C(cfg, 'ai_name') if r['from'] == 'ai' else C(cfg, 'user_name')


def history(store, cfg, n=None, days=None):
    n = n or int(C(cfg, 'history'))
    days = days if days is not None else float(C(cfg, 'history_days'))
    cut = (now() - timedelta(days=days)).isoformat()
    rows = [r for r in store['view'] if r['at'] >= cut][-n:]
    if not rows:                    # 며칠 쉬었다 와도 마지막 몇 마디는 보이게
        rows = store['view'][-6:]

    def line(r):
        t = f"[{r['at'][5:16].replace('T', ' ')}] {who(cfg, r)}: "
        if r.get('img'):
            return t + f"(사진을 보냄{' — 아래 첨부' if r.get('_new') else ''}) {r.get('text') or ''}".rstrip()
        return t + r['text']
    return '\n'.join(line(r) for r in rows)


def memory(store):
    return store['memory'].get('summary') or '(아직 없음)'


# ---------------------------------------------------------------- 답을 말풍선으로
PHOTO = re.compile(r'\(\s*사진\s*[:：]\s*([^()]+?)\s*\)')
PHOTO_RULE = ('- 아주 가끔(대화 여러 번에 한 번 정도), 상황에 어울릴 때만 사진을 보낼 수 있어. '
              '그때는 말풍선 하나를 통째로 (사진: 무엇을 찍은 사진인지 짧은 설명) 형식으로 써. 괄호는 사진에만 써.')
SENT_END = re.compile(r'(?<=[.!?…~])\s+(?=\S)')
STICKER = re.compile(r'\(\s*이모티콘\s*[:：]\s*([^()]+?)\s*\)')


def is_card(p):
    """말풍선 하나를 통째로 쓰는 것 (사진 카드 · 이모티콘)"""
    return bool(PHOTO.fullmatch(p) or STICKER.fullmatch(p))


def sticker_names(cfg):
    return [str(x.get('name') or '').strip() for x in (cfg.get('stickers') or []) if str(x.get('name') or '').strip()]


def sticker_rule(cfg):
    n = sticker_names(cfg)
    if not n:
        return ''
    return ('\n- 이모티콘: 가끔(너무 자주는 말고) 어울릴 때 말풍선 하나를 통째로 (이모티콘: 이름) 으로 보낼 수 있어. '
            '이름은 아래 중에서만 골라.\n  쓸 수 있는 이모티콘: ' + ', '.join(n[:60]))


def clean(text):
    text = re.sub(r'\*[^*\n]+\*', '', text)
    lines = []
    for l in text.split('\n'):
        t = l.strip()
        if re.fullmatch(r'\([^()]*\)', t) and not is_card(t):
            continue
        t = re.sub(r'^\[[0-9: \-]+\]\s*', '', t)                      # [11-28 14:30] 같은 시각 표시
        lines.append(t)
    return '\n'.join(lines).strip()


def strip_marks(p):
    """마침표(.)·쉼표(,) 빼기 — … · ... · ? ! ~ 와 숫자(3.5, 1,000)·주소(naver.com)는 그대로"""
    p = re.sub(r'(?<![.\d])\.(?![.\w])', ' ', p)          # 문장 끝 마침표 하나
    p = re.sub(r'(?<!\d),|,(?!\d)|[，。]', ' ', p)          # 쉼표
    return re.sub(r'[ \t]{2,}', ' ', p).strip()


def bubbles(cfg, text):
    limit = int(C(cfg, 'max_bubbles'))
    name = re.escape(C(cfg, 'ai_name'))
    text = PHOTO.sub(lambda m: f'\n(사진: {m.group(1).strip()})\n', clean(text))
    text = STICKER.sub(lambda m: f'\n(이모티콘: {m.group(1).strip()})\n', text)
    parts = []
    for p in re.split(r'\n+', text):
        p = re.sub(rf'^{name}\s*[:：]\s*', '', p.strip()).strip().strip('"“”').strip()
        if p:
            parts.append(p)
    if C(cfg, 'one_sentence'):      # 말풍선 하나에 한 문장
        out = []
        for p in parts:
            out += [p] if is_card(p) else [x.strip() for x in SENT_END.split(p) if x.strip()]
        parts = out
    if C(cfg, 'no_period') is not False:   # 메신저 말투: 마침표·쉼표 없이
        parts = [p if is_card(p) else strip_marks(p) for p in parts]
        parts = [p for p in parts if p]
    while len(parts) > limit:       # 넘치면 뒤에서부터 옆 말풍선과 합침 (말이 잘리지 않게, 사진은 따로)
        i = next((i for i in range(len(parts) - 1, 0, -1)
                  if not is_card(parts[i]) and not is_card(parts[i - 1])), None)
        if i is None:
            parts = parts[:limit]
            break
        parts[i - 1:i + 1] = [parts[i - 1] + ' ' + parts[i]]
    return parts or ['…']


# ---------------------------------------------------------------- 내 메시지에 답장
def new_photos(store, pending):
    out = []
    for r in store['view']:
        if r.get('img') and r['id'] in pending:
            r['_new'] = True
            try:
                with open(path(r['img']), encoding='utf-8') as f:
                    out.append(('image/jpeg', base64.b64encode(unseal(f.read())).decode()))
            except OSError:
                print('[사진 못 읽음]')
    return out[-3:]


STATUS = re.compile(r'\(\s*상메\s*[:：]\s*([^()\n]*?)\s*\)')
STATUS_RULE = ('- 기분이나 상황이 바뀌어서 카톡 상태메시지를 바꾸고 싶을 때만(자주는 말고, 하루 한두 번 정도), '
               '맨 끝에 따로 한 줄로 (상메: 새 상태메시지) 를 써. 20자 안쪽, 네 말투로. 이 줄은 말풍선에 안 보이고 상태메시지만 바뀌어. '
               '상태메시지를 지우려면 (상메: ) 처럼 비워.')


def take_status(cfg, text):
    """답 안의 (상메: …) 를 빼내서 새 상태메시지로 (없으면 None)"""
    found = STATUS.findall(text)
    text = STATUS.sub('', text)
    if not found or C(cfg, 'auto_status') is False:
        return text, None
    return text, clip(found[-1].strip().strip('"“”'), 60)


def make_chat(store, cfg):
    upto = store.get('answered_upto') or ''
    pending = [r for r in store['view'] if r['from'] == 'me' and r['at'] > upto]
    if not pending:
        print('답할 메시지가 없어요.')
        return None
    t = now()
    day = t.strftime('%Y-%m-%d')
    today = len({r['at'] for r in store['chat'] if r['from'] == 'ai' and r['at'][:10] == day})
    if today >= int(C(cfg, 'max_chat_replies_per_day')):
        print('오늘 답장 한도를 넘었어요.')
        return None
    imgs = new_photos(store, {r['id'] for r in pending})
    u = C(cfg, 'user_name')
    prompt = (fix_josa(f"지금은 {date_label(day)} {t.strftime('%H:%M')}. {u}이(가) 메시지를 보냈어. 이어서 답장해.\n\n") +
              f"# 기억 (지금까지 알게 된 것)\n{memory(store)}\n\n"
              f"# 최근 편지\n{clip((store['letters'].get(max(store['letters'] or [''])) or {}).get('body'), 400) or '(없음)'}\n\n"
              f"{recent_qa(store, cfg)}"
              f"# 대화 (마지막이 방금 온 메시지)\n{history(store, cfg)}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'chat', '짧은 말풍선 1~3개. 메신저처럼 자연스럽게.'))}\n"
              f"- 말풍선마다 줄을 바꿔. 메시지 본문만, 최대 {C(cfg, 'max_bubbles')}줄.\n"
              f"{names(cfg, P(cfg, 'photo', PHOTO_RULE))}{sticker_rule(cfg)}")
    if C(cfg, 'auto_status') is not False:
        st = (store.get('status') or {}).get('text') or ''
        prompt += f"\n\n# 지금 네 카톡 상태메시지\n{st or '(비어 있음)'}\n{STATUS_RULE}"
    if imgs:
        prompt += fix_josa(f'\n- {u}이(가) 사진을 보냈어 (첨부). 사진을 직접 보고 그 내용에 맞게 반응해.')
    text, model = gemini(models(cfg, 'light'), system_prompt(cfg), prompt, temperature=float(C(cfg, 'temperature')),
                         think_level=think(cfg, 'chat'), images=imgs)
    at = stamp()
    text, status = take_status(cfg, text)
    patch = {'chat': [{'id': new_id('a'), 'from': 'ai', 'text': b, 'at': at, 'model': model} for b in bubbles(cfg, text)],
             'answered_upto': max(r['at'] for r in pending)}
    if status is not None and status != ((store.get('status') or {}).get('text') or ''):
        patch['status'] = {'text': status, 'at': at, 'by': 'ai'}
    mem = make_memory(store, cfg, extra_chat=patch['chat'])
    if mem:
        patch['memory'] = mem
    return patch


# ---------------------------------------------------------------- 선톡 (예약 실행이 매시간 확인 → 때가 맞으면 먼저 연락)
PRO_UNANSWERED = 2      # 답 없는 선톡이 이만큼 이어지면 더 안 보냄
PRO_RUN_HOURS = 1.5     # 예약 실행이 실제로 도는 간격 (GitHub 가 늦춰서 대략)


def quiet_hour(cfg, h):
    a, b = int(C(cfg, 'quiet_start')) % 24, int(C(cfg, 'quiet_end')) % 24
    if a == b:
        return False
    return a <= h < b if a < b else (h >= a or h < b)


def ago_label(minutes):
    if minutes < 60:
        return f'{int(minutes)}분'
    if minutes < 60 * 24:
        return f'{int(minutes // 60)}시간'
    return f'{int(minutes // (60 * 24))}일'


def make_proactive(store, cfg, force=False):
    import random
    t = now()
    if not force:
        if C(cfg, 'proactive') is not True:
            print('선톡 꺼짐')
            return None
        if quiet_hour(cfg, t.hour):
            print('조용한 시간')
            return None
    turns = sorted({r['at'] for r in store['chat'] if r['from'] == 'ai' and r.get('pro')})
    last = store['view'][-1] if store['view'] else None
    since = (t - datetime.fromisoformat(last['at'])).total_seconds() / 60 if last else 10 ** 6
    if not force:
        if last and last['from'] == 'me' and last['at'] > (store.get('answered_upto') or ''):
            print('답장할 메시지가 있어서 선톡은 쉼')
            return None
        if since < float(C(cfg, 'proactive_gap')) * 60:
            print('마지막 대화가 얼마 안 됐어요')
            return None
        today = [x for x in turns if x[:10] == t.strftime('%Y-%m-%d')]
        if len(today) >= int(C(cfg, 'proactive_per_day')):
            print('오늘 선톡 다 보냄')
            return None
        last_me = max([r['at'] for r in store['view'] if r['from'] == 'me'] or [''])
        if len([x for x in turns if x > last_me]) >= PRO_UNANSWERED:
            print('답 없는 선톡이 이어져서 기다리는 중')
            return None
        # 확인은 실제로 1~2시간에 한 번꼴 → 오늘 남은 기회에 맞춰 확률을 정하고, 오래 조용할수록 높임
        left = 0
        for k in range(1, 25):
            if quiet_hour(cfg, (t.hour + k) % 24):
                break
            left += 1
        runs_left = max(1.0, left / PRO_RUN_HOURS)
        remaining = int(C(cfg, 'proactive_per_day')) - len(today)
        chance = remaining / runs_left
        gap_h = float(C(cfg, 'proactive_gap'))
        if since >= gap_h * 60 * 2:
            chance = max(chance, 0.6)       # 간격의 두 배 넘게 조용하면 거의 보냄
        if since >= max(gap_h * 3, 8) * 60:
            chance = 1.0                    # 아주 오래 조용하면 꼭 보냄
        if random.random() > min(1.0, chance):
            print(f'이번엔 안 보냄 (확률 {min(1.0, chance):.0%} · 마지막 대화 {ago_label(since)} 전)')
            return None
    u, a = C(cfg, 'user_name'), C(cfg, 'ai_name')
    day = t.strftime('%Y-%m-%d')
    prompt = (fix_josa(f"지금은 {date_label(day)} {t.strftime('%H:%M')}. 마지막 대화는 {ago_label(since)} 전이야. "
                       f"이번엔 {u}이(가) 보낸 게 없고, {a}이(가) 먼저 {u}에게 카톡을 보내는 거야.\n\n") +
              f"# 기억 (지금까지 알게 된 것)\n{memory(store)}\n\n"
              f"# 최근 편지\n{clip((store['letters'].get(max(store['letters'] or [''])) or {}).get('body'), 400) or '(없음)'}\n\n"
              f"{recent_qa(store, cfg)}"
              f"# 최근 대화\n{history(store, cfg) or '(없음)'}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'chat', '짧은 말풍선 1~3개. 메신저처럼 자연스럽게.'))}\n"
              "- 먼저 보내는 연락이야. 지금 요일·시각·최근 일정이나 기억에 어울리게: 안부, 생각나서, 지금 뭐 하는지, 약속·일정 챙기기 같은 것.\n"
              "- 앞 대화를 그대로 이어 붙이거나 같은 말을 되풀이하지 마. 답장을 재촉하지 마.\n"
              f"- 말풍선마다 줄을 바꿔. 메시지 본문만, 최대 {C(cfg, 'max_bubbles')}줄.\n"
              f"{names(cfg, P(cfg, 'photo', PHOTO_RULE))}{sticker_rule(cfg)}")
    if C(cfg, 'auto_status') is not False:
        st = (store.get('status') or {}).get('text') or ''
        prompt += f"\n\n# 지금 네 카톡 상태메시지\n{st or '(비어 있음)'}\n{STATUS_RULE}"
    text, model = gemini(models(cfg, 'light'), system_prompt(cfg), prompt, temperature=float(C(cfg, 'temperature')),
                         think_level=think(cfg, 'chat'))
    at = stamp()
    text, status = take_status(cfg, text)
    patch = {'chat': [{'id': new_id('a'), 'from': 'ai', 'text': b, 'at': at, 'model': model, 'pro': True}
                      for b in bubbles(cfg, text)]}
    if status is not None and status != ((store.get('status') or {}).get('text') or ''):
        patch['status'] = {'text': status, 'at': at, 'by': 'ai'}
    print('선톡 만들었어요')
    return patch


# ---------------------------------------------------------------- 편지 · 답글
# ---------------------------------------------------------------- 오늘의 질문 (매일 질문 하나에 둘이 답함)
QUESTIONS = [
    '처음 만났을 때 나한테 어떤 첫인상을 받았어?', '나랑 꼭 같이 가 보고 싶은 여행지는 어디야?', '요즘 제일 자주 듣는 노래는 뭐야?',
    '우리가 같이 했던 일 중에 제일 기억에 남는 건?', '내가 제일 예뻐 보였던 순간은 언제야?', '하루만 다른 사람이 될 수 있다면 누가 되고 싶어?',
    '스트레스 받을 때 제일 먼저 하는 건 뭐야?', '나한테 아직 말 못 한 작은 비밀 하나만 알려 줘', '어릴 때 꿈은 뭐였어?',
    '지금 당장 먹고 싶은 음식은?', '우리 첫 데이트 장소를 다시 간다면 뭘 하고 싶어?', '내가 해 준 말 중에 제일 기억에 남는 말은?',
    '10년 뒤 우리는 어떤 모습일 것 같아?', '나의 어떤 점이 제일 좋아?', '같이 살면서 꼭 해 보고 싶은 일은?',
    '오늘 하루를 한 단어로 표현하면?', '요즘 제일 고마웠던 사람은 누구야?', '비 오는 날 하고 싶은 건 뭐야?',
    '나랑 싸웠을 때 속으로 무슨 생각해?', '복권 1등에 당첨되면 제일 먼저 뭐 할 거야?', '나를 동물에 비유하면 뭐야? 이유는?',
    '최근에 혼자 몰래 웃었던 일 있어?', '우리만 아는 별명이나 말버릇 중에 제일 좋아하는 건?', '나한테 서운했던 적 있어? 솔직하게',
    '한 달 동안 휴가가 생기면 뭐 하고 싶어?', '나를 처음 좋아하게 된 순간은 언제야?', '지금 방에서 제일 아끼는 물건은?',
    '같이 배워 보고 싶은 게 있어?', '내가 아플 때 해 주고 싶은 것', '우리 기념일에 꼭 하고 싶은 것은?',
    '요즘 고민하고 있는 게 있다면?', '이번 주에 제일 행복했던 순간은?', '나한테 바라는 거 하나만 말해 줘',
    '어떤 계절을 제일 좋아해? 왜?', '잠들기 전에 주로 무슨 생각해?', '내 목소리 들으면 어떤 기분이야?',
    '같이 보고 싶은 영화나 드라마 있어?', '나한테 받고 싶은 선물은?', '제일 자신 있는 요리는 뭐야?',
    '우리가 처음 손잡았던 날 기억나?', '나를 한 문장으로 소개한다면?', '요즘 빠져 있는 거 있어?',
    '하루 종일 같이 집에만 있다면 뭐 하고 싶어?', '내가 없을 때 제일 생각나는 순간은?', '우리 노래를 하나 정한다면?',
    '어렸을 때 제일 좋아했던 장난감이나 놀이는?', '나한테 고마웠던 일 하나만 꼽는다면?', '올해 꼭 이루고 싶은 것',
    '내가 화났을 때 어떻게 달래 주면 좋겠어?', '지금 이 순간 나한테 하고 싶은 말은?', '사랑한다는 말 말고 사랑을 표현하는 너만의 방법은?',
    '아침형 인간이야, 저녁형 인간이야?', '나랑 같이 늙어 간다면 어떤 할머니 할아버지가 되고 싶어?', '최근에 나 때문에 설렜던 순간은?',
]


def recent_qa(store, cfg, n=3):
    qs = [store.get('questions', {})[k] for k in sorted(store.get('questions') or {})[-n:]]
    lines = []
    for q in qs:
        if (q.get('me') or {}).get('text') and (q.get('ai') or {}).get('text'):
            lines.append(f"- Q. {q['q']} / {C(cfg, 'user_name')}: {clip(q['me']['text'], 120)} / 너: {clip(q['ai']['text'], 120)}")
    return ('# 최근 오늘의 질문 (둘이 답한 것)\n' + '\n'.join(lines) + '\n\n') if lines else ''


def make_question(store, cfg, day, force=False):
    import random
    qs = store.setdefault('questions', {})
    if day in qs and not force:
        print('오늘 질문은 이미 있어요')
        return None
    used = {q.get('q') for q in qs.values()}
    left = [q for q in QUESTIONS if q not in used]
    if left:
        q = random.choice(left)
    else:                                   # 준비된 질문을 다 쓰면 AI가 새로 만듦
        prev = '\n'.join(f'- {x}' for x in list(used)[-40:])
        q, _ = gemini(models(cfg, 'light'), '너는 커플이 매일 하나씩 답하는 질문을 만드는 사람이야.',
                      f'연인 둘이 서로 답할 질문 하나만 만들어 줘. 가볍고 다정하게, 한 문장, 질문만 출력.\n# 이미 한 질문 (겹치지 않게)\n{prev}',
                      temperature=1.0, think_level='low')
        q = q.strip().splitlines()[0].strip().strip('"“”')
    print('오늘의 질문 만들었어요')
    return {'question': {'date': day, 'q': q, 'at': stamp()}, 'force': force}


def make_answer(store, cfg, day):
    q = (store.get('questions') or {}).get(day)
    if not q or not (q.get('me') or {}).get('text'):
        print('답할 질문이 없어요 (내 답이 먼저)')
        return None
    if (q.get('ai') or {}).get('text') and (q['ai'].get('for') == q['me'].get('at')):
        print('이미 답했어요')
        return None
    u = C(cfg, 'user_name')
    prompt = (fix_josa(f"오늘의 질문에 {u}이(가) 먼저 답했어. 너도 이 질문에 네 진짜 생각으로 답하고, 그다음 {u}의 답을 보고 한마디 해 줘.\n\n") +
              f"# 질문\n{q['q']}\n\n# {u}의 답\n{q['me']['text']}\n\n"
              f"# 기억\n{memory(store)}\n\n"
              "# 쓰는 법\n- 첫 부분: 질문에 대한 네 답 (메신저 말투, 1~4문장)\n- 그다음 줄에 --- 만 쓰고\n"
              f"- 마지막 부분: {u}의 답에 대한 짧은 반응 (1~2문장)\n- 다른 말은 붙이지 마.")
    text, model = gemini(models(cfg, 'light'), system_prompt(cfg), prompt, temperature=float(C(cfg, 'temperature')),
                         think_level=think(cfg, 'chat'))
    text = clean(text)
    mine, _, react = text.partition('---')
    fix = (lambda x: strip_marks(x)) if C(cfg, 'no_period') is not False else (lambda x: x)
    mine, react = fix(mine.strip()), fix(react.strip())
    return {'qanswer': {'date': day, 'ai': {'text': mine or text, 'react': react, 'at': stamp(), 'model': model,
                                            'for': q['me'].get('at')}}}


def make_letter(store, cfg, day, force):
    if day in store['letters'] and not force:
        print('오늘 편지는 이미 있어요.')
        return None
    u = C(cfg, 'user_name')
    prev = sorted(k for k in store['letters'] if k < day)[-1:]
    prompt = (f"오늘은 {date_label(day)}. 하루를 마무리하며 {u}에게 오늘의 편지를 써 줘.\n\n"
              f"# 기억\n{memory(store)}\n\n"
              f"# 지난 편지 (같은 말 되풀이하지 않기)\n{''.join(clip(store['letters'][k]['body'], 500) for k in prev) or '(없음)'}\n\n"
              f"# 오늘 주고받은 메시지\n{history(store, cfg, n=40, days=1) or '(없음)'}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'letter', '손편지. 500~900자. 오늘 나눈 이야기를 떠올리며.'))}\n- 편지 본문만 출력.")
    body, model = gemini(models(cfg, 'main'), system_prompt(cfg), prompt, max_tokens=8192,
                         temperature=float(C(cfg, 'temperature')), think_level=think(cfg, 'letter'))
    body = re.sub(r'\*[^*\n]+\*', '', body).strip()
    patch = {'letter': {'date': day, 'body': body, 'at': stamp(), 'model': model, 'replies': []}, 'force': force}
    mem = make_memory(store, cfg, letter=(day, body))
    if mem:
        patch['memory'] = mem
    return patch


def make_reply(store, cfg, day):
    lt = store['letters'].get(day)
    if not lt:
        sys.exit('그 날 편지가 없어요.')
    reps = lt.get('replies') or []
    if not reps or reps[-1]['from'] != 'me':
        print('답할 답장이 없어요.')
        return None
    if sum(1 for r in reps if r['from'] == 'ai') >= int(C(cfg, 'max_letter_replies')):
        print('이 편지에는 답글을 더 달지 않아요.')
        return None
    thread = '\n'.join(f"{who(cfg, r)}: {r['text']}" for r in reps)
    prompt = (fix_josa(f"{date_label(day)}에 네가 쓴 편지와, {C(cfg, 'user_name')}이(가) 거기에 단 답장이야. 마지막 답장에 답글을 써.\n\n") +
              f"# 네 편지\n{lt['body']}\n\n# 답장\n{thread}\n\n"
              f"# 쓰는 법\n{names(cfg, P(cfg, 'reply', '짧은 추신. 2~5문장.'))}\n- 본문만.")
    text, model = gemini(models(cfg, 'light'), system_prompt(cfg), prompt,
                         temperature=float(C(cfg, 'temperature')), think_level=think(cfg, 'letter'))
    text = re.sub(r'\*[^*\n]+\*', '', text).strip()
    return {'reply': {'date': day, 'item': {'id': new_id('r'), 'from': 'ai', 'text': text, 'at': stamp(), 'model': model}}}


# ---------------------------------------------------------------- 기억 (메시지 N개마다 · 편지 쓸 때 · 버튼)
def make_memory(store, cfg, extra_chat=(), letter=None, force=False):
    m = store['memory']
    upto = m.get('upto') or ''
    rows = [r for r in store['view'] if r['at'] > upto] + list(extra_chat)
    if not force and len(rows) < int(C(cfg, 'memory_every')) and not letter:
        return None
    if not rows and not letter:
        return None
    convo = '\n'.join(f"[{r['at'][5:16].replace('T', ' ')}] {who(cfg, r)}: {r.get('text') or '(사진)'}" for r in rows[-200:])
    lt = f"\n\n# 오늘 쓴 편지\n{letter[1]}" if letter else ''
    u, a = C(cfg, 'user_name'), C(cfg, 'ai_name')
    prompt = (fix_josa(f"아래는 기존 기억과 그 뒤로 나눈 대화야. {a}이(가) {u}와(과) 대화할 때 참고할 기억을 ") +
              f"{C(cfg, 'memory_chars')}자 안쪽으로 다시 정리해 줘.\n"
              f"- {u}에 대해 새로 알게 된 사실, 요즘 상태, 약속·앞으로 있을 일(날짜 포함), 둘 사이에 있었던 중요한 일 위주.\n"
              "- 오래되고 덜 중요한 건 과감히 빼. 기존 기억에 사람이 직접 고친 내용은 존중해.\n"
              "- 짧은 문장 목록으로, 대화에 실제로 나온 것만. 지어내지 마.\n\n"
              f"# 기존 기억\n{m.get('summary') or '(없음)'}\n\n# 새 대화\n{convo or '(없음)'}{lt}")
    try:
        summary, _ = gemini(models(cfg, 'light'), '너는 대화 기록을 간결하게 정리하는 비서야.', prompt, temperature=0.3, think_level='low')
    except SystemExit:
        print('[기억 정리 건너뜀]')
        return None
    last = max([r['at'] for r in rows] or [upto])
    return {'summary': summary.strip(), 'upto': last, 'at': stamp()}


# ---------------------------------------------------------------- 알림 (휴대폰으로 · data/push.json 의 기기들)
PUSH = 'data/push.json'


def push_messages(cfg, patch):
    """보낼 알림 목록 — 말풍선 하나에 알림 하나 (카톡처럼 쌓임)"""
    a, preview = C(cfg, 'ai_name'), C(cfg, 'push_preview') is not False
    if patch.get('ping'):
        return [{'title': a, 'body': '알림이 잘 와요 🔔', 'tag': 'ping', 'tab': 'chat'}]
    if patch.get('chat'):
        if not preview:
            return [{'title': a, 'body': '새 메시지가 왔어요', 'tag': 'chat', 'tab': 'chat'}]
        return [{'title': a, 'body': '사진을 보냈어요' if PHOTO.fullmatch(c['text']) else '이모티콘을 보냈어요' if STICKER.fullmatch(c['text']) else clip(c['text'], 180),
                 'tag': c.get('id') or new_id('n'), 'tab': 'chat'} for c in patch['chat']]
    if patch.get('letter'):
        return [{'title': a, 'body': '편지가 도착했어요 ✉️', 'tag': 'letter', 'tab': 'letter'}]
    if patch.get('question'):
        q = patch['question']['q']
        return [{'title': '오늘의 질문 💭', 'body': q if preview else '오늘의 질문이 도착했어요', 'tag': 'question', 'tab': 'question'}]
    if patch.get('qanswer'):
        return [{'title': a, 'body': fix_josa(f'{a}이(가) 오늘의 질문에 답했어요 💭'), 'tag': 'qanswer', 'tab': 'question'}]
    if patch.get('reply'):
        t = patch['reply']['item']['text']
        return [{'title': a, 'body': clip(t, 180) if preview else '편지에 답글을 남겼어요', 'tag': 'reply', 'tab': 'letter'}]
    return []


def notify(cfg, patch_path):
    key = ''.join((os.environ.get('PUSH_PRIVATE_KEY') or '').split())
    if not key:
        print('PUSH_PRIVATE_KEY 가 없어서 알림은 건너뜀')
        return
    subs = (load(PUSH, None) or {}).get('subs') or []
    if not subs:
        print('알림 받을 기기가 없어요 (설정 → 알림 에서 켜기)')
        return
    try:
        with open(patch_path, encoding='utf-8') as f:
            msgs = push_messages(cfg, json.load(f))
    except (OSError, TypeError, ValueError):
        msgs = []
    if not msgs:
        return
    from pywebpush import webpush, WebPushException
    owner = (os.environ.get('GITHUB_REPOSITORY') or 'me/x').split('/')[0].lower()
    ok = 0
    for s in subs:
        sent = 0
        for i, msg in enumerate(msgs):
            if i:
                time.sleep(1.2)                 # 순서대로 도착하게 조금씩 띄워서
            try:
                webpush({'endpoint': s['endpoint'], 'keys': s['keys']}, json.dumps(msg, ensure_ascii=False),
                        vapid_private_key=key, vapid_claims={'sub': f'https://{owner}.github.io'},
                        ttl=6 * 3600, headers={'Urgency': 'high'}, timeout=20)
                sent += 1
            except WebPushException as e:
                print(f"[알림 실패] HTTP {getattr(e.response, 'status_code', '?')} (기기에서 알림을 다시 켜 주세요)")
                break
            except Exception as e:
                print(f'[알림 실패] {type(e).__name__}')
                break
        ok += sent == len(msgs)
    print(f'[알림] {ok}/{len(subs)}곳에 {len(msgs)}개씩 보냄')


# ---------------------------------------------------------------- 결과 덧붙이기
def archive(chat):
    month = now().strftime('%Y-%m')
    by = {}
    for r in chat:
        if r['at'][:7] < month:
            by.setdefault(r['at'][:7], []).append(r)
    for mth, rows in by.items():
        f = f'{ARCHIVE}chat-{mth}.json'
        old = load(f, None) or {'month': mth, 'chat': []}
        have = {x.get('id'): x for x in old['chat']}
        changed = not os.path.exists(path(f))
        for r in rows:
            if have.get(r['id']) != r:
                have[r['id']] = r
                changed = True
        if changed:
            write(f, {'month': mth, 'chat': sorted(have.values(), key=lambda x: x.get('at', ''))})


def apply(store, patch):
    store.pop('view', None)
    ids = {r.get('id') for r in store['chat']}
    for r in patch.get('chat') or []:
        if r['id'] not in ids:
            store['chat'].append(r)
    if patch.get('answered_upto') and patch['answered_upto'] > (store.get('answered_upto') or ''):
        store['answered_upto'] = patch['answered_upto']
    lt = patch.get('letter')
    if lt and (lt['date'] not in store['letters'] or patch.get('force')):
        store['letters'][lt['date']] = lt
    rp = patch.get('reply')
    if rp and rp['date'] in store['letters']:
        reps = store['letters'][rp['date']].setdefault('replies', [])
        if rp['item']['id'] not in {x.get('id') for x in reps}:
            reps.append(rp['item'])
    qn = patch.get('question')
    if qn and (qn['date'] not in store.setdefault('questions', {}) or patch.get('force')):
        store['questions'][qn['date']] = {'date': qn['date'], 'q': qn['q'], 'at': qn['at']}
    qa = patch.get('qanswer')
    if qa and qa['date'] in (store.get('questions') or {}):
        store['questions'][qa['date']]['ai'] = qa['ai']
    if patch.get('status') and patch['status'].get('at', '') > (store.get('status') or {}).get('at', ''):
        old = store.get('status') or {}
        if old.get('text'):
            store['status_log'] = (store.get('status_log') or [])[-29:] + [old]
        store['status'] = patch['status']
    if patch.get('memory'):
        old = store.get('memory') or {}
        if old.get('summary'):
            log = store.setdefault('memory_log', [])
            if not any(x.get('summary') == old['summary'] for x in log):
                log.append(old)
            store['memory_log'] = log[-40:]
        store['memory'] = patch['memory']
    archive(store['chat'])                       # 지난달까지 대화는 월별 기록으로 (지워지기 전에)
    cut = (now() - timedelta(days=KEEP_DAYS)).strftime('%Y-%m-%d')
    store['chat'] = sorted((r for r in store['chat'] if r['at'][:10] >= cut), key=lambda r: r['at'])
    store['updated_at'] = stamp()
    return store


def main():
    global TZ
    ap = argparse.ArgumentParser()
    ap.add_argument('mode', choices=['chat', 'letter', 'reply', 'memory', 'apply', 'ping', 'notify', 'proactive', 'question', 'answer'])
    ap.add_argument('patch', nargs='?')
    ap.add_argument('--date', default='')
    ap.add_argument('--force', action='store_true')
    ap.add_argument('--out')
    a = ap.parse_args()
    cfg = load(CONFIG, None) or {}
    try:
        TZ = ZoneInfo(C(cfg, 'timezone'))
    except Exception:
        pass
    if a.mode == 'apply':
        try:
            with open(a.patch, encoding='utf-8') as f:
                patch = json.load(f)
        except (OSError, TypeError):
            print('덧붙일 결과가 없어요.')
            return
        write(STORE, apply(load_store(), patch))
        print('저장했어요.')
        return
    if a.mode == 'notify':
        notify(cfg, a.patch)
        return
    if not cfg:
        sys.exit(f'{CONFIG} 를 읽지 못했어요. 사이트 설정에서 먼저 저장해 주세요.')
    store = load_store()
    if a.mode == 'chat':
        patch = make_chat(store, cfg)
    elif a.mode == 'letter':
        patch = make_letter(store, cfg, a.date or letter_day(), a.force)
    elif a.mode == 'reply':
        patch = make_reply(store, cfg, a.date or letter_day())
    elif a.mode == 'proactive':          # 예약 실행: 질문 시각이면 오늘의 질문 먼저, 아니면 선톡 확인
        patch = None
        t = now()
        if not a.force and C(cfg, 'question') is not False and t.hour >= int(C(cfg, 'question_hour')) % 24 \
                and letter_day(t) not in (store.get('questions') or {}):
            patch = make_question(store, cfg, letter_day(t))
        if not patch:
            patch = make_proactive(store, cfg, a.force)
    elif a.mode == 'question':
        patch = make_question(store, cfg, a.date or letter_day(), a.force)
    elif a.mode == 'answer':
        patch = make_answer(store, cfg, a.date or letter_day())
    elif a.mode == 'ping':
        patch = {'ping': True}
    else:
        mem = make_memory(store, cfg, force=True)
        patch = {'memory': mem} if mem else None
    if patch and a.out:
        write_plain(a.out, patch)
        print('만들었어요.')


if __name__ == '__main__':
    main()

'use strict';

const REVIEW_CLEAR = 2; // 復習リストから外すのに必要な連続正解数
const KEY = {
  records: 'shoninQuiz.records',   // 学習記録(問題IDごと)
  settings: 'shoninQuiz.settings', // 出題の設定
  session: 'shoninQuiz.session',   // 解いている途中のクイズ
  csv: 'shoninQuiz.csv'            // iPhoneから読み込んだCSV
};
const DEFAULTS = { mode: 'all', fields: [], order: 'random', shuffle: true, count: '10' };

let questions = [];
let byId = new Map();
let csvErrors = [];
let source = 'bundled';
let records = Object.create(null);
let settings = { ...DEFAULTS };
let session = null;

/* ---------- 保存 ---------- */

function load(key) {
  try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
}
function save(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    alert('端末に保存できませんでした。空き容量と、Safariがプライベートブラウズになっていないかを確認してください。');
    return false;
  }
}

/* ---------- CSV ---------- */

function parseCsv(text) {
  const rows = [];
  let cells = [], cell = '', quoted = false, line = 1, start = 1;
  const endRow = () => {
    cells.push(cell);
    rows.push({ line: start, cells });
    cells = []; cell = '';
  };
  text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '\n') line++;
    if (quoted) {
      if (c !== '"') cell += c;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else quoted = false;
    } else if (c === '"' && cell.trim() === '') { cell = ''; quoted = true; }
    else if (c === ',') { cells.push(cell); cell = ''; }
    else if (c === '\n') { endRow(); start = line; }
    else cell += c;
  }
  if (cell !== '' || cells.length) endRow();
  return { rows, unclosed: quoted ? start : 0 };
}

function readQuestions(text) {
  const { rows, unclosed } = parseCsv(text);
  const list = [], errors = [], seen = new Set();
  if (unclosed) errors.push(`${unclosed}行目: 「"」が閉じられていません`);
  rows.forEach(({ line, cells }, index) => {
    const c = cells.map((v) => v.trim());
    if (c.every((v) => v === '')) return;
    if (index === 0 && c[0].toUpperCase() === 'ID') return;
    if (unclosed === line) return;
    const fail = (msg) => errors.push(`${line}行目: ${msg}`);
    if (c.slice(9).some((v) => v !== '')) return fail('列が多すぎます。文中に「,」があるときは、その欄全体を「"」で囲んでください');
    if (c.length < 8) return fail(`列が足りません(${c.length}列)`);
    const [id, field, text, c1, c2, c3, c4, answerText, note = ''] = c;
    const choices = [c1, c2, c3, c4];
    const answer = answerText.normalize('NFKC');
    if (!id) return fail('IDが空です');
    if (seen.has(id)) return fail(`ID「${id}」が重複しています`);
    if (!text) return fail('問題文が空です');
    if (choices.includes('')) return fail('空の選択肢があります');
    if (!/^[1-4]$/.test(answer)) return fail(`正解番号「${answerText}」は1〜4にしてください`);
    seen.add(id);
    list.push({ id, field: field || '分野なし', text, choices, answer: Number(answer) - 1, note });
  });
  return { list, errors };
}

function setQuestions(result, from) {
  questions = result.list;
  csvErrors = result.errors;
  byId = new Map(questions.map((q) => [q.id, q]));
  source = from;
}

async function loadBundled() {
  try {
    const res = await fetch('questions.csv');
    if (!res.ok) throw new Error();
    setQuestions(readQuestions(await res.text()), 'bundled');
  } catch {
    setQuestions({ list: [], errors: ['問題ファイル(questions.csv)を読み込めませんでした。通信できる場所で開き直してください'] }, 'bundled');
  }
}

/* ---------- 学習記録 ---------- */

function recordAnswer(id, correct) {
  const r = records[id] || { ok: 0, ng: 0, streak: 0, review: false };
  if (correct) {
    r.ok++;
    r.streak++;
    if (r.streak >= REVIEW_CLEAR) r.review = false;
  } else {
    r.ng++;
    r.streak = 0;
    r.review = true;
  }
  r.last = new Date().toISOString();
  records[id] = r;
  save(KEY.records, records);
  return r;
}

function cleanRecords(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const out = Object.create(null);
  const num = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
  for (const [id, r] of Object.entries(raw)) {
    if (!r || typeof r !== 'object') return null;
    out[id] = {
      ok: num(r.ok), ng: num(r.ng), streak: num(r.streak),
      review: r.review === true, last: typeof r.last === 'string' ? r.last : ''
    };
  }
  return out;
}

const reviewList = () => questions.filter((q) => records[q.id] && records[q.id].review);

/* ---------- 出題 ---------- */

function shuffled(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function candidates() {
  if (settings.mode === 'review') return reviewList();
  if (settings.mode === 'field') return questions.filter((q) => settings.fields.includes(q.field));
  return questions;
}

function pick() {
  let list = candidates();
  if (settings.order === 'random') list = shuffled(list);
  return settings.count === 'all' ? list : list.slice(0, Number(settings.count));
}

// order[表示位置] = CSVでの選択肢の位置。正誤は必ずCSVでの位置で判定する
function startQuiz(list) {
  session = {
    items: list.map((q) => ({
      id: q.id,
      order: settings.shuffle ? shuffled([0, 1, 2, 3]) : [0, 1, 2, 3],
      picked: null,
      correct: null
    }))
  };
  save(KEY.session, session);
  showNext();
}

function restoreSession() {
  const s = load(KEY.session);
  if (!s || !Array.isArray(s.items)) return;
  s.items = s.items.filter((it) => it && byId.has(it.id) && Array.isArray(it.order)
    && [...it.order].sort().join() === '0,1,2,3');
  session = s.items.some((it) => it.picked === null) ? s : null;
}

function showNext() {
  const index = session.items.findIndex((it) => it.picked === null);
  if (index < 0) showResult(); else showQuestion(index);
}

// 解説の {1}〜{4} を、画面に出ている番号に置き換える
function noteFor(q, order) {
  return q.note.replace(/\{([1-4])\}/g, (_, n) => String(order.indexOf(Number(n) - 1) + 1));
}

/* ---------- 画面の部品 ---------- */

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'class') node.className = v;
    else if (typeof v === 'boolean' && k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...children.filter((c) => c !== null && c !== undefined));
  return node;
}
const button = (label, onclick, cls = '') => el('button', { type: 'button', class: `btn ${cls}`, onclick }, label);

function render(...nodes) {
  document.getElementById('app').replaceChildren(...nodes.filter(Boolean));
  window.scrollTo(0, 0);
}

function segment(options, isOn, onPick, wrap) {
  return el('div', { class: wrap ? 'seg wrap' : 'seg', role: 'group' },
    ...options.map(([value, label]) => el('button', {
      type: 'button', 'aria-pressed': String(isOn(value)), onclick: () => onPick(value)
    }, label)));
}

/* ---------- ホーム ---------- */

function showHome() {
  const fields = [...new Set(questions.map((q) => q.field))];
  settings.fields = settings.fields.filter((f) => fields.includes(f));
  const set = (key) => (value) => {
    const y = window.scrollY;
    settings[key] = value;
    save(KEY.settings, settings);
    showHome();
    window.scrollTo(0, y);
  };
  const choose = (key, options) => segment(options, (v) => settings[key] === v, set(key));
  const review = reviewList().length;
  const total = candidates().length;
  const n = settings.count === 'all' ? total : Math.min(total, Number(settings.count));
  const remaining = session ? session.items.filter((it) => it.picked === null).length : 0;

  let startLabel = `${n}問をはじめる`;
  if (!n) {
    startLabel = !questions.length ? '問題がありません'
      : settings.mode === 'review' ? '復習する問題はありません' : '分野を選んでください';
  }
  const start = button(startLabel, () => {
    if (remaining && !confirm(`途中のクイズ(残り${remaining}問)を終わりにして、新しく始めますか？\n解答済みの記録は残ります。`)) return;
    startQuiz(pick());
  }, 'primary');
  start.disabled = !n;

  render(
    el('h1', {}, '昇任試験 4択クイズ'),
    el('p', { class: 'sub' }, `全${questions.length}問 ・ 復習リスト ${review}問`),
    csvErrors.length ? errorCard('読み込めなかった問題があります', csvErrors) : null,
    remaining ? button(`前回の続きから(残り${remaining}問)`, showNext) : null,
    el('h2', {}, '出題する問題'),
    choose('mode', [['all', '全問'], ['field', '分野別'], ['review', '間違えた問題']]),
    settings.mode === 'field' ? el('h2', {}, '分野(複数選べます)') : null,
    settings.mode === 'field' ? segment(fields.map((f) => [f, f]), (f) => settings.fields.includes(f),
      (f) => set('fields')(settings.fields.includes(f)
        ? settings.fields.filter((x) => x !== f) : [...settings.fields, f]), true) : null,
    el('h2', {}, '出題順'),
    choose('order', [['csv', '順番どおり'], ['random', 'ランダム']]),
    el('h2', {}, '選択肢の並び'),
    choose('shuffle', [[false, 'そのまま'], [true, 'シャッフル']]),
    el('h2', {}, '出題数'),
    choose('count', [['10', '10問'], ['20', '20問'], ['all', '全問']]),
    el('h2', {}, 'データ'),
    button('問題と学習記録の管理', () => showManage()),
    el('div', { class: 'bar' }, start)
  );
}

function errorCard(title, errors) {
  const shown = errors.slice(0, 10);
  return el('div', { class: 'card notice' }, el('p', {}, el('strong', {}, title)),
    el('ul', {}, ...shown.map((e) => el('li', {}, e)),
      errors.length > shown.length ? el('li', {}, `ほか${errors.length - shown.length}件`) : null));
}

/* ---------- 出題画面 ---------- */

function showQuestion(index) {
  const items = session.items;
  const item = items[index];
  const q = byId.get(item.id);
  const last = index === items.length - 1;
  const feedback = el('div', { 'aria-live': 'polite' });
  const next = button('選択肢をタップしてください', showNext, 'primary');
  next.disabled = true;

  const choices = item.order.map((original, i) => el('button', {
    type: 'button', class: 'choice', onclick: () => answer(original)
  }, el('span', { class: 'num' }, String(i + 1)), el('span', { class: 'text' }, q.choices[original])));

  function answer(original) {
    if (item.picked !== null) return;
    item.picked = original;
    item.correct = original === q.answer;
    const wasReview = Boolean(records[q.id] && records[q.id].review);
    const r = recordAnswer(q.id, item.correct);
    save(KEY.session, session);

    const moved = item.order.some((o, i) => o !== i);
    const showOriginal = moved && q.note && !/\{[1-4]\}/.test(q.note);
    choices.forEach((b, i) => {
      const o = item.order[i];
      const text = b.querySelector('.text');
      b.disabled = true;
      if (o === q.answer) {
        b.classList.add('ok');
        text.append(el('span', { class: 'tag' }, o === original ? '○ あなたの解答・正解' : '○ 正解'));
      } else if (o === original) {
        b.classList.add('ng');
        text.append(el('span', { class: 'tag' }, '× あなたの解答'));
      }
      // 解説が「1は誤り」のように元の番号で書かれていても対応が分かるようにする
      if (showOriginal) text.append(el('span', { class: 'orig' }, `元の番号: ${o + 1}`));
    });

    let status = '';
    if (!item.correct) status = '復習リストに入れました。';
    else if (wasReview && !r.review) status = `${REVIEW_CLEAR}回連続正解！ 復習リストから外しました。`;
    else if (r.review) status = `あと${REVIEW_CLEAR - r.streak}回続けて正解すると、復習リストから外れます。`;

    feedback.className = `card feedback ${item.correct ? 'ok' : 'ng'}`;
    feedback.append(
      el('p', { class: 'verdict' }, item.correct ? '○ 正解' : '× 不正解'),
      el('p', { class: 'pre' }, q.note ? noteFor(q, item.order) : '(解説はありません)'));
    if (status) feedback.append(el('p', { class: 'sub' }, status));
    next.textContent = last ? '結果を見る' : '次の問題へ';
    next.disabled = false;
    feedback.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }

  const done = () => items.some((it) => it.picked !== null);
  render(
    el('div', { class: 'top' },
      el('span', {}, `${index + 1} / ${items.length}問`),
      el('button', {
        type: 'button',
        onclick: () => {
          if (!done()) { finishSession(); return showHome(); }
          if (confirm('ここで終了して結果を見ますか？\n「キャンセル」で問題に戻ります。')) showResult();
        }
      }, '終了')),
    el('div', { class: 'progress' }, el('div', { style: `width:${(index + 1) / items.length * 100}%` })),
    el('p', { class: 'sub' }, q.field),
    el('p', { class: 'question pre' }, q.text),
    ...choices, feedback,
    el('div', { class: 'bar' }, next)
  );
}

function finishSession() {
  session = null;
  localStorage.removeItem(KEY.session);
}

/* ---------- 結果 ---------- */

function showResult() {
  const answered = session.items.filter((it) => it.picked !== null);
  const wrong = answered.filter((it) => !it.correct);
  const ok = answered.length - wrong.length;
  finishSession();

  render(
    el('h1', {}, '結果'),
    el('div', { class: 'card score' }, el('span', {}, '正答率'),
      el('strong', {}, `${Math.round(ok / answered.length * 100)}%`),
      el('span', {}, `${answered.length}問中 ${ok}問正解`)),
    el('h2', {}, `間違えた問題(${wrong.length}問)`),
    ...(wrong.length ? wrong.map((it) => {
      const q = byId.get(it.id);
      return el('dl', { class: 'card miss' },
        el('dt', {}, `${q.id} ・ ${q.field}`), el('dd', { class: 'q pre' }, q.text),
        el('dt', {}, 'あなたの解答'), el('dd', {}, `× ${q.choices[it.picked]}`),
        el('dt', {}, '正解'), el('dd', {}, `○ ${q.choices[q.answer]}`),
        q.note ? el('dt', {}, '解説') : null,
        // 一覧には番号が出ないので、{番号} は選択肢の文に置き換える
        q.note ? el('dd', { class: 'pre' }, q.note.replace(/\{([1-4])\}/g, (_, n) => `「${q.choices[n - 1]}」`)) : null);
    }) : [el('p', { class: 'card' }, '全問正解です。')]),
    wrong.length ? button('間違えた問題をもう一度', () => startQuiz(wrong.map((it) => byId.get(it.id)))) : null,
    el('div', { class: 'bar' }, button('ホームに戻る', showHome, 'primary'))
  );
}

/* ---------- 管理画面 ---------- */

function fileButton(label, accept, onFile) {
  const input = el('input', { type: 'file', accept, hidden: true });
  input.addEventListener('change', async () => {
    const file = input.files[0];
    input.value = '';
    if (file) await onFile(file);
  });
  return el('div', {}, button(label, () => input.click()), input);
}

function showManage(message = '', errors = []) {
  const count = Object.keys(records).length;
  render(
    el('h1', {}, '問題と学習記録の管理'),
    message ? el('p', { class: 'card message pre', role: 'status' }, message) : null,
    errors.length ? errorCard('確認が必要な行', errors) : null,
    el('h2', {}, '問題(CSV)'),
    el('p', { class: 'sub' }, `使用中: ${source === 'bundled' ? 'アプリ付属のquestions.csv' : 'この端末で読み込んだCSV'}(${questions.length}問)`),
    fileButton('CSVファイルを読み込む', '.csv,text/csv,text/comma-separated-values,text/plain', importCsv),
    el('p', { class: 'sub' }, '今の問題と入れ替わります。IDが同じ問題の学習記録は引き継ぎます。'),
    source === 'device' ? button('アプリ付属の問題に戻す', async () => {
      if (!confirm('この端末で読み込んだCSVを外し、アプリ付属の問題に戻しますか？\n学習記録は残ります。')) return;
      localStorage.removeItem(KEY.csv);
      await loadBundled();
      restoreSession();
      showManage('アプリ付属の問題に戻しました。');
    }) : null,
    el('h2', {}, '学習記録'),
    el('p', { class: 'sub' }, `${count}問分の記録があります。機種変更やアプリの削除の前に書き出してください。`),
    button('学習記録を書き出す', exportRecords),
    fileButton('学習記録を読み込む', '.json,application/json', importRecords),
    button('学習記録をすべて消す', () => {
      if (!confirm('すべての学習記録と復習リストを消しますか？\nこの操作は取り消せません。')) return;
      records = Object.create(null);
      save(KEY.records, records);
      showManage('学習記録を消しました。');
    }, 'danger'),
    el('div', { class: 'bar' }, button('ホームに戻る', showHome, 'primary'))
  );
}

async function importCsv(file) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
  } catch {
    return showManage('読み込めませんでした。文字コードがUTF-8ではないようです。\nExcelでは「CSV UTF-8(コンマ区切り)」を選んで保存し直してください。');
  }
  const result = readQuestions(text);
  if (!result.list.length) {
    return showManage('読み込める問題がありませんでした。今の問題はそのままです。', result.errors);
  }
  if (result.errors.length && !confirm(`${result.errors.length}件の行に問題があります。\n${result.errors.slice(0, 3).join('\n')}\n\nその行を除いて${result.list.length}問を読み込みますか？`)) {
    return showManage('読み込みを中止しました。今の問題はそのままです。', result.errors);
  }
  if (!save(KEY.csv, text)) return;
  const kept = result.list.filter((q) => records[q.id]).length;
  setQuestions(result, 'device');
  restoreSession();
  showManage(`${result.list.length}問を読み込みました。\nこのうち${kept}問は学習記録を引き継いでいます。`, result.errors);
}

async function exportRecords() {
  const d = new Date();
  const stamp = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, '0')).join('');
  const data = JSON.stringify({ app: 'shonin-quiz', version: 1, exportedAt: d.toISOString(), records }, null, 2);
  const file = new File([data], `quiz-kiroku-${stamp}.json`, { type: 'application/json' });
  // iPhoneでは共有画面から「"ファイル"に保存」を選べる
  if (navigator.maxTouchPoints > 0 && navigator.canShare && navigator.canShare({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (e) {
      if (e.name === 'AbortError') return;
    }
  }
  const url = URL.createObjectURL(file);
  const a = el('a', { href: url, download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

async function importRecords(file) {
  let data = null;
  try { data = JSON.parse(await file.text()); } catch { /* 下でまとめて扱う */ }
  const next = data && data.app === 'shonin-quiz' ? cleanRecords(data.records) : null;
  if (!next) return showManage('学習記録のファイルではないため、読み込みませんでした。今の記録はそのままです。');
  const n = Object.keys(next).length;
  if (Object.keys(records).length && !confirm(`今の学習記録を、ファイルの記録(${n}問分)に置き換えますか？`)) return;
  if (!save(KEY.records, next)) return;
  records = next;
  showManage(`${n}問分の学習記録を読み込みました。`);
}

/* ---------- 起動 ---------- */

async function init() {
  records = cleanRecords(load(KEY.records)) || Object.create(null);
  const saved = load(KEY.settings);
  if (saved && typeof saved === 'object') settings = { ...DEFAULTS, ...saved };
  if (!Array.isArray(settings.fields)) settings.fields = [];

  const deviceCsv = load(KEY.csv);
  const result = typeof deviceCsv === 'string' ? readQuestions(deviceCsv) : null;
  if (result && result.list.length) setQuestions(result, 'device');
  else await loadBundled();

  restoreSession();
  showHome();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
}
init();

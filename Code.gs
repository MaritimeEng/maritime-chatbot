/**
 * 海事英語教育支援システム ― Google Apps Script（バックエンド）
 *
 * 役割
 *  1. 監視モード・コピペ禁止モードの設定を保存し、GitHub Pages に配信する
 *  2. フォームの回答シートを集計し、開発者ページにだけ返す（パスワード必須）
 *
 * 設置場所: フォームの回答先スプレッドシート →「拡張機能」→「Apps Script」
 * パスワード: コードには書かず、「プロジェクトの設定」→「スクリプト プロパティ」に
 *             ADMIN_PASSWORD という名前で登録してください。
 */

// =====================================================
//  設定
// =====================================================
const APP = {
  RESPONSE_SHEET_NAME: "",      // 回答シート名。空ならヘッダーに「タイムスタンプ」がある最初のシートを自動検出
  ROSTER_SHEET_NAME: "名簿",     // 未利用者一覧に使う名簿シート（A列に学籍番号。1行目は見出し）
  TEST_IDS: ["0", "0000000", "0000001"], // 動作確認に使った学籍番号（正答率や名簿照合の集計から除く）
  TIMEZONE: "Asia/Tokyo",

  TOKEN_TTL_SECONDS: 6 * 60 * 60, // ログインの有効時間（最大6時間）
  MAX_LOGIN_FAILS: 5,             // この回数間違えると一時ロック
  LOCK_MINUTES: 10,

  // 不正利用検知のしきい値
  DETECTION_DAYS: 30,             // 直近何日分を検知対象にするか
  SESSION_MINUTES: 100,           // 「同一授業時間」とみなす間隔（90分授業＋前後）
  BULK_WINDOW_MINUTES: 5,         // 大量送信を判定する時間幅
  BULK_MAX_POSTS: 40,             // 上の時間幅でこれを超えたら警告

  // 試験モードで使うシート名（なければ自動で作成します）
  EXAM_SHEET: "Exams",                   // 試験の一覧（教員が編集）
  EXAM_QUESTION_SHEET: "ExamQuestions",  // 問題と模範解答（教員が編集）
  EXAM_RESULT_SHEET: "ExamResults",      // 試験結果（自動で追記）
  EXAM_ANSWER_SHEET: "ExamAnswers"       // 問題ごとの解答（自動で追記）
};

// フォームの質問タイトル（シートの見出し）。日本語の見出しでも認識できるよう別名を並べています。
const COLUMNS = {
  timestamp:   ["タイムスタンプ", "Timestamp"],
  studentId:   ["Student ID", "学籍番号"],
  deviceId:    ["Device ID", "端末ID"],
  opponent:    ["Opponent", "相手役"],
  scenario:    ["Scenario", "シナリオ", "シナリオ名"],
  userInput:   ["User Input", "ユーザー入力"],
  response:    ["System Response", "応答", "システム応答"],
  recognized:  ["Speech Recognition Result", "音声認識の結果"],
  inputMethod: ["Input Method", "入力方法"],
  pasteCount:  ["Paste Count", "貼り付け回数"]
};

// =====================================================
//  入口
// =====================================================

// GET: 学生用ページが設定を読み込む（パスワード不要・設定値のみ）
function doGet(e) {
  const action = (e && e.parameter && e.parameter.action) || "settings";
  if (action === "settings") return json_({ ok: true, settings: getSettings_() });
  return json_({ ok: false, error: "unknown action" });
}

// POST: 開発者ページからの要求（ログイン以外はトークン必須）
// ※ GitHub Pages から送るときは Content-Type: text/plain にします（CORS の事前確認を避けるため）
function doPost(e) {
  let body;
  try {
    body = JSON.parse((e && e.postData && e.postData.contents) || "{}");
  } catch (err) {
    return json_({ ok: false, error: "invalid request" });
  }

  try {
    if (body.action === "login") return json_(login_(body.password));

    // ---- 試験モード（学生用。パスワード不要） ----
    // 模範解答はブラウザに渡さず、採点はこの GAS の中だけで行います。
    switch (body.action) {
      case "getExamList":
        return json_({ ok: true, exams: getExamList_() });
      case "getExamQuestions":
        return json_(Object.assign({ ok: true }, startExam_(body)));
      case "saveExamAnswer":
        return json_(Object.assign({ ok: true }, saveExamAnswer_(body)));
      case "saveExamResult":
        return json_(Object.assign({ ok: true }, saveExamResult_(body)));
    }

    if (!isValidToken_(body.token)) return json_({ ok: false, error: "unauthorized" });

    switch (body.action) {
      case "logout":
        CacheService.getScriptCache().remove("token_" + body.token);
        return json_({ ok: true });
      case "getSettings":
        return json_({ ok: true, settings: getSettings_() });
      case "setSettings":
        return json_({ ok: true, settings: setSettings_(body.settings || {}) });
      case "dashboard":
        return json_(Object.assign({ ok: true }, dashboard_()));
      case "search":
        return json_(Object.assign({ ok: true }, searchStudent_(body.studentId)));
      case "classMonitor":
        return json_(Object.assign({ ok: true }, classMonitor_(body.date, body.start, body.end)));
      case "examDashboard":
        return json_(Object.assign({ ok: true }, examDashboard_()));
      case "practiceQuestions":
        return json_(Object.assign({ ok: true }, practiceQuestions_(body.fromDate, body.toDate)));
      case "rangeCheck":
        return json_(Object.assign({ ok: true }, rangeCheck_(body.fromDate, body.fromTime, body.toDate, body.toTime)));
      default:
        return json_({ ok: false, error: "unknown action" });
    }
  } catch (err) {
    return json_({ ok: false, error: String((err && err.message) || err) });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// =====================================================
//  認証
// =====================================================
function login_(password) {
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get("login_fails") || 0);
  if (fails >= APP.MAX_LOGIN_FAILS) {
    return { ok: false, error: `ログインの失敗が続いたため、${APP.LOCK_MINUTES}分間ロックしています。` };
  }

  const expected = PropertiesService.getScriptProperties().getProperty("ADMIN_PASSWORD");
  if (!expected) return { ok: false, error: "ADMIN_PASSWORD がスクリプト プロパティに設定されていません。" };

  if (String(password || "") !== expected) {
    cache.put("login_fails", String(fails + 1), APP.LOCK_MINUTES * 60);
    return { ok: false, error: "パスワードが違います。" };
  }

  cache.remove("login_fails");
  const token = Utilities.getUuid();
  cache.put("token_" + token, "1", APP.TOKEN_TTL_SECONDS);
  return { ok: true, token: token };
}

function isValidToken_(token) {
  if (!token || typeof token !== "string") return false;
  return CacheService.getScriptCache().get("token_" + token) === "1";
}

// =====================================================
//  設定（監視モード・コピペ禁止モード）
// =====================================================
function getSettings_() {
  const p = PropertiesService.getScriptProperties();
  return {
    monitorMode: p.getProperty("MONITOR_MODE") === "true",
    copyPasteBan: p.getProperty("COPY_PASTE_BAN") === "true",
    updatedAt: p.getProperty("SETTINGS_UPDATED_AT") || ""
  };
}

function setSettings_(settings) {
  const p = PropertiesService.getScriptProperties();
  if (typeof settings.monitorMode === "boolean") p.setProperty("MONITOR_MODE", String(settings.monitorMode));
  if (typeof settings.copyPasteBan === "boolean") p.setProperty("COPY_PASTE_BAN", String(settings.copyPasteBan));
  p.setProperty("SETTINGS_UPDATED_AT", fmt_(new Date()));
  return getSettings_();
}

// =====================================================
//  データ読み込み
// =====================================================
function getResponseSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  if (APP.RESPONSE_SHEET_NAME) {
    const named = ss.getSheetByName(APP.RESPONSE_SHEET_NAME);
    if (!named) throw new Error(`シート「${APP.RESPONSE_SHEET_NAME}」が見つかりません。`);
    return named;
  }
  const sheets = ss.getSheets();
  for (let i = 0; i < sheets.length; i++) {
    const sh = sheets[i];
    const lastCol = sh.getLastColumn();
    if (lastCol < 1) continue;
    const header = sh.getRange(1, 1, 1, lastCol).getValues()[0].map(h => String(h).trim());
    if (header.some(h => COLUMNS.timestamp.indexOf(h) >= 0)) return sh;
  }
  throw new Error("フォームの回答シートが見つかりません。フォームとスプレッドシートがリンクされているか確認してください。");
}

function readLogs_() {
  const values = getResponseSheet_().getDataRange().getValues();
  if (values.length < 2) return [];

  const header = values[0].map(h => String(h).trim());
  const idx = {};
  Object.keys(COLUMNS).forEach(key => {
    idx[key] = header.findIndex(h => COLUMNS[key].indexOf(h) >= 0);
  });
  const str = (row, key) => (idx[key] >= 0 ? String(row[idx[key]] == null ? "" : row[idx[key]]).trim() : "");

  const logs = [];
  for (let r = 1; r < values.length; r++) {
    const row = values[r];
    const rawTs = idx.timestamp >= 0 ? row[idx.timestamp] : "";
    const ts = rawTs instanceof Date ? rawTs : new Date(rawTs);
    if (isNaN(ts.getTime())) continue;

    let opponent = str(row, "opponent");
    let scenario = str(row, "scenario");
    // 旧形式（相手役の欄に "Umitakamaru / crossing1" とまとめて記録）にも対応
    if (!scenario && opponent.indexOf(" / ") >= 0) {
      const parts = opponent.split(" / ");
      opponent = parts[0];
      scenario = parts.slice(1).join(" / ");
    }

    logs.push({
      ts: ts,
      studentId: str(row, "studentId"),
      deviceId: str(row, "deviceId"),
      opponent: opponent,
      scenario: scenario,
      userInput: str(row, "userInput"),
      response: str(row, "response"),
      recognized: str(row, "recognized"),
      inputMethod: str(row, "inputMethod") || "typing",
      pasteCount: Number(str(row, "pasteCount")) || 0
    });
  }
  return logs;
}

function readRoster_() {
  const sh = SpreadsheetApp.getActiveSpreadsheet().getSheetByName(APP.ROSTER_SHEET_NAME);
  if (!sh || sh.getLastRow() < 2) return null;
  return sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues()
    .map(r => String(r[0]).trim())
    .filter(Boolean);
}

// =====================================================
//  集計
// =====================================================
function dashboard_() {
  const logs = readLogs_();
  return {
    generatedAt: fmt_(new Date()),
    stats: computeStats_(logs),
    students: computeStudents_(logs),
    suspicious: detectSuspicious_(logs),
    paste: computePaste_(logs)
  };
}

function computeStats_(logs) {
  const today = fmtDate_(new Date());
  const students = new Set();
  const byScenario = {};
  let todayCount = 0, voice = 0, typing = 0, pasteTotal = 0;

  logs.forEach(l => {
    if (fmtDate_(l.ts) === today) todayCount++;
    if (l.studentId) students.add(l.studentId);
    const key = l.scenario ? `${l.opponent} / ${l.scenario}` : (l.opponent || "(不明)");
    byScenario[key] = (byScenario[key] || 0) + 1;
    if (l.inputMethod.indexOf("voice") === 0) voice++; else typing++;
    pasteTotal += l.pasteCount;
  });

  return {
    total: logs.length,
    today: todayCount,
    studentCount: students.size,
    voiceCount: voice,
    typingCount: typing,
    averagePaste: logs.length ? Math.round((pasteTotal / logs.length) * 100) / 100 : 0,
    byScenario: Object.keys(byScenario)
      .map(k => ({ scenario: k, count: byScenario[k] }))
      .sort((a, b) => b.count - a.count)
  };
}

function computeStudents_(logs) {
  const map = {};
  logs.forEach(l => {
    if (!l.studentId) return;
    const s = map[l.studentId] || (map[l.studentId] = { studentId: l.studentId, devices: {}, count: 0, last: null });
    s.count++;
    if (l.deviceId) s.devices[l.deviceId] = true;
    if (!s.last || l.ts > s.last) s.last = l.ts;
  });
  return Object.keys(map).map(k => map[k])
    .sort((a, b) => b.last - a.last)
    .map(s => ({ studentId: s.studentId, deviceIds: Object.keys(s.devices), count: s.count, lastUsed: fmt_(s.last) }));
}

function computePaste_(logs) {
  const map = {};
  let total = 0;
  logs.forEach(l => {
    total += l.pasteCount;
    if (!l.studentId) return;
    const s = map[l.studentId] || (map[l.studentId] = { studentId: l.studentId, total: 0, posts: 0 });
    s.total += l.pasteCount;
    s.posts++;
  });
  return {
    overall: {
      total: total,
      posts: logs.length,
      average: logs.length ? Math.round((total / logs.length) * 100) / 100 : 0
    },
    byStudent: Object.keys(map).map(k => map[k])
      .map(s => ({ studentId: s.studentId, total: s.total, posts: s.posts, average: Math.round((s.total / s.posts) * 100) / 100 }))
      .sort((a, b) => b.total - a.total)
  };
}

// 不正利用の検知（警告のみ。自動停止はしない）
function detectSuspicious_(logs) {
  const since = new Date(Date.now() - APP.DETECTION_DAYS * 24 * 60 * 60 * 1000);
  const recent = logs.filter(l => l.ts >= since).sort((a, b) => a.ts - b.ts);
  const sessionMs = APP.SESSION_MINUTES * 60 * 1000;
  const alerts = [];

  // 1. 同一端末から複数の学籍番号
  const byDevice = groupBy_(recent.filter(l => l.deviceId), l => l.deviceId);
  Object.keys(byDevice).forEach(deviceId => {
    const ids = unique_(byDevice[deviceId].map(l => l.studentId).filter(Boolean));
    if (ids.length >= 2) {
      alerts.push({
        level: "警告", type: "同一端末から複数の学籍番号",
        target: `端末 ${deviceId}`,
        detail: `学籍番号: ${ids.join(", ")}`,
        time: fmt_(byDevice[deviceId][byDevice[deviceId].length - 1].ts)
      });
    }
  });

  // 2. 同一授業時間中の不自然な利用
  //   a) 同じ学籍番号が短時間に別の端末から使われた（なりすまし・代理入力の可能性）
  const byStudent = groupBy_(recent.filter(l => l.studentId && l.deviceId), l => l.studentId);
  Object.keys(byStudent).forEach(studentId => {
    const rows = byStudent[studentId];
    const flagged = {};
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1], b = rows[i];
      if (a.deviceId !== b.deviceId && b.ts - a.ts <= sessionMs) {
        const day = fmtDate_(b.ts);
        if (flagged[day]) continue;
        flagged[day] = true;
        alerts.push({
          level: "注意", type: "同一授業時間中に複数の端末",
          target: `学籍番号 ${studentId}`,
          detail: `${fmtTime_(a.ts)} 端末 ${a.deviceId} → ${fmtTime_(b.ts)} 端末 ${b.deviceId}`,
          time: fmt_(b.ts)
        });
      }
    }
  });

  //   b) 同じ端末で短時間に学籍番号が切り替わった
  Object.keys(byDevice).forEach(deviceId => {
    const rows = byDevice[deviceId].filter(l => l.studentId);
    const flagged = {};
    for (let i = 1; i < rows.length; i++) {
      const a = rows[i - 1], b = rows[i];
      if (a.studentId !== b.studentId && b.ts - a.ts <= sessionMs) {
        const day = fmtDate_(b.ts);
        if (flagged[day]) continue;
        flagged[day] = true;
        alerts.push({
          level: "警告", type: "同一授業時間中に学籍番号を切り替え",
          target: `端末 ${deviceId}`,
          detail: `${fmtTime_(a.ts)} ${a.studentId} → ${fmtTime_(b.ts)} ${b.studentId}`,
          time: fmt_(b.ts)
        });
      }
    }
  });

  // 3. 異常な大量送信（端末ごと・学籍番号ごと）
  const windowMs = APP.BULK_WINDOW_MINUTES * 60 * 1000;
  [["deviceId", "端末"], ["studentId", "学籍番号"]].forEach(pair => {
    const key = pair[0], label = pair[1];
    const groups = groupBy_(recent.filter(l => l[key]), l => l[key]);
    Object.keys(groups).forEach(id => {
      const rows = groups[id];
      let start = 0, peak = 0, peakAt = null;
      for (let end = 0; end < rows.length; end++) {
        while (rows[end].ts - rows[start].ts > windowMs) start++;
        const n = end - start + 1;
        if (n > peak) { peak = n; peakAt = rows[end].ts; }
      }
      if (peak > APP.BULK_MAX_POSTS) {
        alerts.push({
          level: "警告", type: "異常な大量送信",
          target: `${label} ${id}`,
          detail: `${APP.BULK_WINDOW_MINUTES}分間に最大 ${peak} 回の送信`,
          time: fmt_(peakAt)
        });
      }
    });
  });

  return alerts.sort((a, b) => (a.time < b.time ? 1 : -1));
}

// 学籍番号検索
function searchStudent_(studentId) {
  const id = String(studentId || "").trim();
  if (!id) throw new Error("学籍番号を入力してください。");

  const rows = readLogs_().filter(l => l.studentId === id).sort((a, b) => b.ts - a.ts);
  const byScenario = {};
  rows.forEach(l => {
    const key = l.scenario ? `${l.opponent} / ${l.scenario}` : l.opponent;
    byScenario[key] = (byScenario[key] || 0) + 1;
  });

  const practice = practiceSummary_(rows);

  return {
    studentId: id,
    count: rows.length,
    practice: practice,
    byScenario: Object.keys(byScenario).map(k => ({ scenario: k, count: byScenario[k] })).sort((a, b) => b.count - a.count),
    rows: rows.slice(0, 500).map(l => ({
      time: fmt_(l.ts), opponent: l.opponent, scenario: l.scenario,
      inputMethod: l.inputMethod, pasteCount: l.pasteCount, deviceId: l.deviceId, response: l.response
    }))
  };
}

// =====================================================
//  練習モードの正答率（ログの Scenario 欄の問題番号と、System Response の Correct / Incorrect で集計）
// =====================================================
const PRACTICE_ID_PATTERN = /^[A-F]-\d+-\d+/;   // 例: B-1-1（再挑戦のときは「B-1-1 (retry)」）

// 練習モードの回答かどうか
function isPracticeLog_(l) {
  return (l.response === "Correct" || l.response === "Incorrect") && PRACTICE_ID_PATTERN.test(l.scenario);
}

// 再挑戦の印を外した問題番号
function questionIdOf_(l) {
  return l.scenario.replace(/\s*\(retry\)\s*$/, "").trim();
}

// 問題ごとの解答数・正解数・正答率（正答率の低い順）
function summarizeQuestions_(logs) {
  const map = {};
  logs.forEach(l => {
    const q = questionIdOf_(l);
    const m = map[q] || (map[q] = { questionId: q, total: 0, correct: 0 });
    m.total++;
    if (l.response === "Correct") m.correct++;
  });
  return Object.keys(map)
    .map(k => {
      const m = map[k];
      return { questionId: m.questionId, total: m.total, correct: m.correct,
               rate: m.total ? Math.round(m.correct / m.total * 1000) / 10 : 0 };
    })
    .sort((a, b) => (a.rate - b.rate) || (b.total - a.total) || (a.questionId < b.questionId ? -1 : 1));
}

// 1人分の練習の正答率（学籍番号検索で使う）
function practiceSummary_(logs) {
  const practice = logs.filter(isPracticeLog_);
  const correct = practice.filter(l => l.response === "Correct").length;
  return {
    answered: practice.length,
    correct: correct,
    rate: practice.length ? Math.round(correct / practice.length * 1000) / 10 : null,
    questions: summarizeQuestions_(practice)
  };
}

// 日付と時刻の文字列（"2026-12-29", "13:00"）を Date にする
function parseDateTime_(dateStr, timeStr) {
  const d = String(dateStr || "").split(/[-\/]/).map(Number);
  const t = String(timeStr || "00:00").split(":").map(Number);
  if (d.length !== 3 || t.length < 2 || [].concat(d, t).some(isNaN)) {
    throw new Error("日付と時刻を正しく入力してください。");
  }
  return new Date(d[0], d[1] - 1, d[2], t[0], t[1], 0);
}

// 問題別正答率（期間は省略可。省略すると全期間）
function practiceQuestions_(fromDate, toDate) {
  const from = fromDate ? parseDateTime_(fromDate, "00:00") : null;
  const to = toDate ? parseDateTime_(toDate, "23:59") : null;
  if (to) to.setSeconds(59);

  const logs = readLogs_().filter(l =>
    l.studentId &&
    APP.TEST_IDS.indexOf(l.studentId) < 0 &&
    isPracticeLog_(l) &&
    (!from || l.ts >= from) &&
    (!to || l.ts <= to)
  );
  const students = unique_(logs.map(l => l.studentId));

  return {
    generatedAt: fmt_(new Date()),
    answered: logs.length,
    studentCount: students.length,
    questions: summarizeQuestions_(logs)
  };
}

// 名簿照合（課題の期間に、名簿の学生が使ったかを確認する）
function rangeCheck_(fromDate, fromTime, toDate, toTime) {
  const from = parseDateTime_(fromDate, fromTime);
  const to = parseDateTime_(toDate, toTime);
  to.setSeconds(59);
  if (to <= from) throw new Error("終了日時は開始日時より後にしてください。");

  const logs = readLogs_().filter(l =>
    l.studentId &&
    APP.TEST_IDS.indexOf(l.studentId) < 0 &&
    l.ts >= from && l.ts <= to
  );
  const groups = groupBy_(logs, l => l.studentId);
  const users = Object.keys(groups).map(id => {
    const rows = groups[id];
    const practice = rows.filter(isPracticeLog_);
    const correct = practice.filter(l => l.response === "Correct").length;
    return {
      studentId: id,
      count: rows.length,
      practiceAnswered: practice.length,
      practiceCorrect: correct,
      rate: practice.length ? Math.round(correct / practice.length * 1000) / 10 : null,
      pasteTotal: rows.reduce((sum, r) => sum + r.pasteCount, 0),
      first: fmt_(rows[0].ts),
      last: fmt_(rows[rows.length - 1].ts)
    };
  }).sort((a, b) => (a.studentId < b.studentId ? -1 : 1));

  const roster = readRoster_();
  const used = new Set(users.map(u => u.studentId));
  return {
    range: `${fmt_(from)} 〜 ${fmt_(to)}`,
    users: users,
    rosterLoaded: Boolean(roster),
    nonUsers: roster ? roster.filter(id => !used.has(id)) : [],
    notInRoster: roster ? users.map(u => u.studentId).filter(id => roster.indexOf(id) < 0) : []
  };
}

// 授業監視（指定日時の利用者・未利用者）
function classMonitor_(date, start, end) {
  const d = String(date || "").split(/[-\/]/).map(Number);
  const s = String(start || "").split(":").map(Number);
  const e = String(end || "").split(":").map(Number);
  if (d.length !== 3 || s.length < 2 || e.length < 2 || [].concat(d, s, e).some(isNaN)) {
    throw new Error("日付と時刻を正しく入力してください。");
  }
  const from = new Date(d[0], d[1] - 1, d[2], s[0], s[1], 0);
  const to = new Date(d[0], d[1] - 1, d[2], e[0], e[1], 59);
  if (to <= from) throw new Error("終了時刻は開始時刻より後にしてください。");

  const inRange = readLogs_().filter(l => l.ts >= from && l.ts <= to && l.studentId);
  const groups = groupBy_(inRange, l => l.studentId);
  const users = Object.keys(groups).map(id => {
    const rows = groups[id];
    return {
      studentId: id,
      count: rows.length,
      first: fmtTime_(rows[0].ts),
      last: fmtTime_(rows[rows.length - 1].ts),
      deviceIds: unique_(rows.map(r => r.deviceId).filter(Boolean)),
      pasteTotal: rows.reduce((sum, r) => sum + r.pasteCount, 0)
    };
  }).sort((a, b) => (a.studentId < b.studentId ? -1 : 1));

  const roster = readRoster_();
  const used = new Set(users.map(u => u.studentId));
  return {
    range: `${fmt_(from)} 〜 ${fmtTime_(to)}`,
    users: users,
    rosterLoaded: Boolean(roster),
    nonUsers: roster ? roster.filter(id => !used.has(id)) : [],
    notInRoster: roster ? users.map(u => u.studentId).filter(id => roster.indexOf(id) < 0) : []
  };
}

// =====================================================
//  補助
// =====================================================
function groupBy_(arr, keyFn) {
  const out = {};
  arr.forEach(x => { const k = keyFn(x); (out[k] = out[k] || []).push(x); });
  Object.keys(out).forEach(k => out[k].sort((a, b) => a.ts - b.ts));
  return out;
}
function unique_(arr) { return arr.filter((x, i) => arr.indexOf(x) === i); }
function fmt_(d) { return d ? Utilities.formatDate(d, APP.TIMEZONE, "yyyy/MM/dd HH:mm:ss") : ""; }
function fmtDate_(d) { return Utilities.formatDate(d, APP.TIMEZONE, "yyyy/MM/dd"); }
function fmtTime_(d) { return Utilities.formatDate(d, APP.TIMEZONE, "HH:mm"); }

// =====================================================
//  動作確認用（エディタで選んで「実行」すると、ログに結果が出ます）
// =====================================================
function testDashboard() {
  const result = dashboard_();
  Logger.log(JSON.stringify(result.stats, null, 2));
  Logger.log(`不正利用の警告: ${result.suspicious.length} 件`);
}

// =====================================================
// =====================================================
//  ここから試験モード
//
//  学習モードのログ（Google フォーム → 回答シート）とは完全に分けて記録します。
//   ・Exams          … 試験の一覧（教員が編集）
//   ・ExamQuestions  … 問題と模範解答（教員が編集）
//   ・ExamResults    … 試験ごとの結果（自動で追記）
//   ・ExamAnswers    … 問題ごとの解答（自動で追記）
//
//  重要：模範解答は学生のブラウザへ送らず、採点はこの GAS の中だけで行います。
//        （リスニング問題だけは読み上げる英文を送る必要があるため、例外です）
// =====================================================
// =====================================================

const EXAM_COLUMNS = {
  exams: ["Exam ID", "Exam Name", "Question Count", "Time Limit (min)", "Categories", "Shuffle", "Show Answers", "Active", "Description"],
  questions: ["Exam ID", "Question ID", "Category", "Type", "Prompt", "Audio Text", "Correct Answer", "Accept", "Points"],
  results: ["Timestamp", "Student ID", "Device ID", "Exam Name", "Start Time", "End Time", "Completion Time",
            "Score", "Max Score", "Correct Count", "Wrong Count", "Paste Count", "Status", "Attempt ID"],
  answers: ["Timestamp", "Exam Name", "Student ID", "Question ID", "Question", "Student Answer", "Correct Answer",
            "Correct / Wrong", "Answer Time", "Attempt ID"]
};

// 問題の種類
//   ja        : 英文を見て日本語に訳す（英文は読み上げる）
//   en        : 日本語を見て英語に訳す
//   listening : 英文を読み上げ、聞き取った英文を入力する
//   short     : 場面を読み、英語で応答する（Ship / VTS の通信文など）
const EXAM_TYPES = ["ja", "en", "listening", "short"];

// =====================================================
//  シートの用意
// =====================================================
function getOrCreateSheet_(name, header) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight("bold");
    sh.setFrozenRows(1);
  }
  return sh;
}

// 見出し行から「列名 → 列番号」の対応表を作る
function headerMap_(sheet) {
  const lastCol = sheet.getLastColumn();
  if (lastCol < 1) return {};
  const header = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  const map = {};
  header.forEach((h, i) => { map[String(h).trim()] = i; });
  return map;
}

function readSheetRows_(name, header) {
  const sh = getOrCreateSheet_(name, header);
  if (sh.getLastRow() < 2) return [];
  const map = headerMap_(sh);
  const values = sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).getValues();

  return values.map(row => {
    const obj = {};
    header.forEach(key => {
      const idx = map[key];
      obj[key] = (idx === undefined) ? "" : row[idx];
    });
    return obj;
  }).filter(obj => header.some(k => String(obj[k]).trim() !== ""));   // 空行は無視
}

function str_(v) { return String(v == null ? "" : v).trim(); }
function bool_(v, defaultValue) {
  const s = str_(v).toLowerCase();
  if (s === "") return defaultValue;
  return ["true", "yes", "1", "はい", "○", "o", "on"].indexOf(s) >= 0;
}
function splitList_(v) {
  return str_(v).split(/[|,、，]/).map(x => x.trim()).filter(Boolean);
}

// =====================================================
//  採点に使う文字列の正規化
// =====================================================

// 英語：大文字小文字・句読点・余分な空白・引用符の違いを無視する
function normalizeEn_(text) {
  return str_(text)
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”"]/g, "")
    .replace(/[,!?;]/g, "")
    .replace(/[.:](?!\d)/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// 日本語：空白・句読点・記号・全角半角の違いを無視する
function normalizeJa_(text) {
  return str_(text)
    .normalize("NFKC")
    .replace(/[\s、。,.．，・!?！？「」『』()（）"'“”‘’]/g, "")
    .trim();
}

function isAnswerCorrect_(question, answer) {
  const candidates = [question.correctAnswer].concat(question.accept || []);
  if (question.type === "ja") {
    const a = normalizeJa_(answer);
    return a !== "" && candidates.some(c => normalizeJa_(c) === a);
  }
  const a = normalizeEn_(answer);
  return a !== "" && candidates.some(c => normalizeEn_(c) === a);
}

// =====================================================
//  試験の定義を読む
// =====================================================
function readExams_() {
  return readSheetRows_(APP.EXAM_SHEET, EXAM_COLUMNS.exams).map(row => ({
    examId: str_(row["Exam ID"]),
    name: str_(row["Exam Name"]),
    questionCount: Number(row["Question Count"]) || 0,     // 0 または空欄 = 範囲内のすべて
    timeLimit: Number(row["Time Limit (min)"]) || 0,       // 0 または空欄 = 制限なし
    categories: splitList_(row["Categories"]),             // 空欄 = 全分野
    shuffle: bool_(row["Shuffle"], true),
    showAnswers: bool_(row["Show Answers"], false),        // 結果画面に模範解答を出すか
    active: bool_(row["Active"], true),
    description: str_(row["Description"])
  })).filter(e => e.examId && e.name);
}

function readExamQuestions_() {
  return readSheetRows_(APP.EXAM_QUESTION_SHEET, EXAM_COLUMNS.questions).map((row, i) => {
    const type = str_(row["Type"]).toLowerCase() || "short";
    return {
      examIds: splitList_(row["Exam ID"]),
      questionId: str_(row["Question ID"]) || `Q${i + 1}`,
      category: str_(row["Category"]) || "未分類",
      type: EXAM_TYPES.indexOf(type) >= 0 ? type : "short",
      prompt: str_(row["Prompt"]),
      audioText: str_(row["Audio Text"]),
      correctAnswer: str_(row["Correct Answer"]),
      accept: splitList_(row["Accept"]),
      points: Number(row["Points"]) || 1
    };
  }).filter(q => q.correctAnswer);
}

// その試験で出題しうる問題（出題範囲の絞り込み）
function questionsForExam_(exam, allQuestions) {
  return allQuestions.filter(q => {
    const idOk = q.examIds.length === 0 ||
                 q.examIds.indexOf("ALL") >= 0 || q.examIds.indexOf("*") >= 0 ||
                 q.examIds.indexOf(exam.examId) >= 0;
    const catOk = exam.categories.length === 0 || exam.categories.indexOf(q.category) >= 0;
    return idOk && catOk;
  });
}

// 学生ごとに出題順を変える（同じ学生・同じ試験なら、読み込み直しても同じ順序）
function seededShuffle_(list, seedText) {
  let seed = 0;
  const s = String(seedText || "");
  for (let i = 0; i < s.length; i++) seed = (seed * 31 + s.charCodeAt(i)) >>> 0;

  const out = list.slice();
  for (let i = out.length - 1; i > 0; i--) {
    seed = (seed * 1103515245 + 12345) >>> 0;   // 線形合同法
    const j = seed % (i + 1);
    const tmp = out[i]; out[i] = out[j]; out[j] = tmp;
  }
  return out;
}

// =====================================================
//  学生用の処理
// =====================================================

// 試験の一覧（公開中のものだけ）
function getExamList_() {
  const all = readExamQuestions_();
  return readExams_().filter(e => e.active).map(exam => {
    const pool = questionsForExam_(exam, all);
    const count = exam.questionCount > 0 ? Math.min(exam.questionCount, pool.length) : pool.length;
    return {
      examId: exam.examId,
      name: exam.name,
      description: exam.description,
      timeLimit: exam.timeLimit,
      questionCount: count,
      available: count > 0,
      categories: exam.categories
    };
  });
}

// 試験を開始し、問題を返す（模範解答は含めない）
function startExam_(body) {
  const examId = str_(body.examId);
  const studentId = str_(body.studentId);
  if (!examId) throw new Error("試験が指定されていません。");
  if (!studentId) throw new Error("学籍番号を入力してください。");

  const exam = readExams_().filter(e => e.examId === examId && e.active)[0];
  if (!exam) throw new Error("指定された試験が見つかりません。");

  let pool = questionsForExam_(exam, readExamQuestions_());
  if (pool.length === 0) throw new Error("この試験には問題が登録されていません。");

  if (exam.shuffle) pool = seededShuffle_(pool, studentId + "|" + examId);
  if (exam.questionCount > 0) pool = pool.slice(0, exam.questionCount);

  const attemptId = Utilities.getUuid();
  const maxScore = pool.reduce((sum, q) => sum + q.points, 0);

  return {
    attemptId: attemptId,
    exam: {
      examId: exam.examId,
      name: exam.name,
      description: exam.description,
      timeLimit: exam.timeLimit,
      showAnswers: exam.showAnswers
    },
    maxScore: maxScore,
    // 模範解答（Correct Answer / Accept）はここに含めません
    questions: pool.map((q, i) => ({
      no: i + 1,
      questionId: q.questionId,
      category: q.category,
      type: q.type,
      points: q.points,
      // 問題文。リスニングでは問題文を伏せ、読み上げ用の英文だけを渡します
      prompt: q.type === "listening" ? "" : q.prompt,
      speakText: (q.type === "listening") ? (q.audioText || q.correctAnswer)
               : (q.type === "ja" ? (q.audioText || q.prompt) : "")
    }))
  };
}

// 1問ずつ採点して記録する
function saveExamAnswer_(body) {
  const examId = str_(body.examId);
  const questionId = str_(body.questionId);
  const studentId = str_(body.studentId);
  const attemptId = str_(body.attemptId);
  const answer = str_(body.answer);
  if (!examId || !questionId || !attemptId) throw new Error("解答の情報が不足しています。");

  const exam = readExams_().filter(e => e.examId === examId)[0];
  const question = questionsForExam_(exam || { examId: examId, categories: [] }, readExamQuestions_())
    .filter(q => q.questionId === questionId)[0];
  if (!question) throw new Error("問題が見つかりません: " + questionId);

  const correct = isAnswerCorrect_(question, answer);
  const sh = getOrCreateSheet_(APP.EXAM_ANSWER_SHEET, EXAM_COLUMNS.answers);
  sh.appendRow([
    new Date(),
    exam ? exam.name : examId,
    studentId,
    questionId,
    question.type === "listening" ? (question.audioText || question.correctAnswer) : question.prompt,
    answer,
    question.correctAnswer,
    correct ? "Correct" : "Wrong",
    Number(body.answerTime) || 0,   // 秒
    attemptId
  ]);

  // 試験中は正誤を返しません（結果は終了後にまとめて表示します）
  return { saved: true };
}

// 試験を終了し、採点結果を返す
function saveExamResult_(body) {
  const examId = str_(body.examId);
  const attemptId = str_(body.attemptId);
  const studentId = str_(body.studentId);
  if (!examId || !attemptId) throw new Error("試験の情報が不足しています。");

  const status = (str_(body.status) === "Aborted") ? "Aborted" : "Completed";
  const exam = readExams_().filter(e => e.examId === examId)[0];
  const examName = exam ? exam.name : examId;

  // 出題された問題（学生ごとの出題順を再現して特定する）
  let pool = questionsForExam_(exam || { examId: examId, categories: [] }, readExamQuestions_());
  if (!exam || exam.shuffle) pool = seededShuffle_(pool, studentId + "|" + examId);
  if (exam && exam.questionCount > 0) pool = pool.slice(0, exam.questionCount);

  // この受験で記録された解答を読む
  const answerSheet = getOrCreateSheet_(APP.EXAM_ANSWER_SHEET, EXAM_COLUMNS.answers);
  const answered = {};
  if (answerSheet.getLastRow() >= 2) {
    const map = headerMap_(answerSheet);
    answerSheet.getRange(2, 1, answerSheet.getLastRow() - 1, answerSheet.getLastColumn()).getValues()
      .forEach(row => {
        if (str_(row[map["Attempt ID"]]) !== attemptId) return;
        answered[str_(row[map["Question ID"]])] = {
          answer: str_(row[map["Student Answer"]]),
          correct: str_(row[map["Correct / Wrong"]]) === "Correct",
          time: Number(row[map["Answer Time"]]) || 0
        };
      });
  }

  // 採点（未解答は誤答として数えます）
  let score = 0, maxScore = 0, correctCount = 0, wrongCount = 0;
  const byCategory = {};
  const review = [];

  pool.forEach(q => {
    const a = answered[q.questionId];
    const isCorrect = Boolean(a && a.correct);
    maxScore += q.points;
    if (isCorrect) { score += q.points; correctCount++; } else { wrongCount++; }

    const c = byCategory[q.category] || (byCategory[q.category] = { category: q.category, correct: 0, total: 0 });
    c.total++;
    if (isCorrect) c.correct++;

    review.push({
      questionId: q.questionId,
      category: q.category,
      prompt: q.type === "listening" ? (q.audioText || q.correctAnswer) : q.prompt,
      yourAnswer: a ? a.answer : "",
      correct: isCorrect,
      points: q.points,
      // 模範解答は、教員が「Show Answers」を有効にした試験でのみ返します
      correctAnswer: (exam && exam.showAnswers) ? q.correctAnswer : ""
    });
  });

  const startTime = body.startTime ? new Date(body.startTime) : null;
  const endTime = body.endTime ? new Date(body.endTime) : new Date();
  const seconds = startTime ? Math.max(0, Math.round((endTime - startTime) / 1000)) : 0;
  const mmss = `${Math.floor(seconds / 60)}:${("0" + (seconds % 60)).slice(-2)}`;

  getOrCreateSheet_(APP.EXAM_RESULT_SHEET, EXAM_COLUMNS.results).appendRow([
    new Date(), studentId, str_(body.deviceId), examName,
    startTime ? fmt_(startTime) : "", fmt_(endTime), mmss,
    score, maxScore, correctCount, wrongCount, Number(body.pasteCount) || 0, status, attemptId
  ]);

  return {
    status: status,
    examName: examName,
    score: score,
    maxScore: maxScore,
    correctCount: correctCount,
    wrongCount: wrongCount,
    rate: maxScore ? Math.round((score / maxScore) * 100) : 0,
    completionTime: mmss,
    byCategory: Object.keys(byCategory).map(k => byCategory[k]),
    showAnswers: Boolean(exam && exam.showAnswers),
    review: review
  };
}

// =====================================================
//  開発者ページ用の集計
// =====================================================
function examDashboard_() {
  const results = readSheetRows_(APP.EXAM_RESULT_SHEET, EXAM_COLUMNS.results);
  const answers = readSheetRows_(APP.EXAM_ANSWER_SHEET, EXAM_COLUMNS.answers);

  // 試験ごとの集計（中断した受験は、平均点から除いて別に数えます）
  const exams = {};
  results.forEach(r => {
    const name = str_(r["Exam Name"]);
    if (!name) return;
    const e = exams[name] || (exams[name] = { examName: name, students: {}, scores: [], aborted: 0, pasteTotal: 0, times: [] });

    const studentId = str_(r["Student ID"]);
    if (studentId) e.students[studentId] = true;
    e.pasteTotal += Number(r["Paste Count"]) || 0;

    if (str_(r["Status"]) === "Aborted") { e.aborted++; return; }

    const max = Number(r["Max Score"]) || 0;
    e.scores.push({ score: Number(r["Score"]) || 0, max: max });

    const mmss = str_(r["Completion Time"]).split(":");
    if (mmss.length === 2) e.times.push(Number(mmss[0]) * 60 + Number(mmss[1]));
  });

  const examList = Object.keys(exams).map(name => {
    const e = exams[name];
    const scores = e.scores.map(x => x.score);
    const avg = arr => arr.length ? Math.round((arr.reduce((a, b) => a + b, 0) / arr.length) * 10) / 10 : 0;
    return {
      examName: name,
      takers: Object.keys(e.students).length,
      completed: scores.length,
      aborted: e.aborted,
      averageScore: avg(scores),
      maxScore: scores.length ? Math.max.apply(null, scores) : 0,
      minScore: scores.length ? Math.min.apply(null, scores) : 0,
      fullScore: e.scores.length ? Math.max.apply(null, e.scores.map(x => x.max)) : 0,
      averageMinutes: e.times.length ? Math.round((avg(e.times) / 60) * 10) / 10 : 0,
      pasteTotal: e.pasteTotal
    };
  }).sort((a, b) => (a.examName < b.examName ? -1 : 1));

  // 問題別の正答率（1人が同じ問題に複数回答えた場合は、最後の解答を採用）
  const perQuestion = {};
  const seen = {};
  answers.forEach(a => {
    const key = `${str_(a["Exam Name"])}|${str_(a["Question ID"])}|${str_(a["Student ID"])}|${str_(a["Attempt ID"])}`;
    seen[key] = {
      examName: str_(a["Exam Name"]),
      questionId: str_(a["Question ID"]),
      question: str_(a["Question"]),
      correct: str_(a["Correct / Wrong"]) === "Correct",
      time: Number(a["Answer Time"]) || 0
    };
  });

  Object.keys(seen).forEach(key => {
    const a = seen[key];
    const id = `${a.examName}|${a.questionId}`;
    const q = perQuestion[id] || (perQuestion[id] = {
      examName: a.examName, questionId: a.questionId, question: a.question, correct: 0, total: 0, timeTotal: 0
    });
    q.total++;
    q.timeTotal += a.time;
    if (a.correct) q.correct++;
  });

  const questionStats = Object.keys(perQuestion).map(k => {
    const q = perQuestion[k];
    return {
      examName: q.examName,
      questionId: q.questionId,
      question: q.question.length > 60 ? q.question.slice(0, 60) + "…" : q.question,
      correct: q.correct,
      total: q.total,
      rate: q.total ? Math.round((q.correct / q.total) * 100) : 0,
      averageSeconds: q.total ? Math.round(q.timeTotal / q.total) : 0
    };
  }).sort((a, b) => a.rate - b.rate);   // 正答率の低い順（つまずきやすい問題が上に出ます）

  return { generatedAt: fmt_(new Date()), exams: examList, questions: questionStats };
}

// =====================================================
//  初回の準備：シートと記入例を作る
//  （GAS エディタでこの関数を選んで「実行」してください）
// =====================================================
function setupExamSheets() {
  const exams = getOrCreateSheet_(APP.EXAM_SHEET, EXAM_COLUMNS.exams);
  const questions = getOrCreateSheet_(APP.EXAM_QUESTION_SHEET, EXAM_COLUMNS.questions);
  getOrCreateSheet_(APP.EXAM_RESULT_SHEET, EXAM_COLUMNS.results);
  getOrCreateSheet_(APP.EXAM_ANSWER_SHEET, EXAM_COLUMNS.answers);

  if (exams.getLastRow() < 2) {
    exams.appendRow(["exam01", "海事英語総合試験", 20, 30, "", true, false, true, "Ship・VTS・Listening から出題します。"]);
    exams.appendRow(["exam02", "Ship試験", 10, 15, "Ship", true, true, true, "船舶間通信の試験です。"]);
  }

  if (questions.getLastRow() < 2) {
    questions.appendRow(["exam01,exam02", "S01", "Ship", "short",
      "横切り関係で、相手船を右舷側に見ています。避航の意図を伝えてください。", "",
      "Umitakamaru. This is Shiojimaru. I will alter course to starboard and pass astern of you. Over.",
      "Umitakamaru, this is Shiojimaru. I will alter course to starboard and pass astern of you, over.", 5]);
    questions.appendRow(["exam01", "L01", "Listening", "listening", "", "Say again. What is your present course and speed?",
      "Say again. What is your present course and speed?", "", 5]);
    questions.appendRow(["exam01", "A01", "Anchor", "ja", "Heave up the anchor.", "", "錨を巻き上げよ。", "錨を巻き上げろ。|アンカーを巻き上げよ。", 5]);
    questions.appendRow(["exam01", "A02", "Anchor", "en", "錨鎖を止めろ。", "", "Hold on cable.", "Hold on the cable.", 5]);
  }

  Logger.log("試験用のシートを用意しました: %s / %s / %s / %s",
    APP.EXAM_SHEET, APP.EXAM_QUESTION_SHEET, APP.EXAM_RESULT_SHEET, APP.EXAM_ANSWER_SHEET);
}

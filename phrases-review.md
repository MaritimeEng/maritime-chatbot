# 揚投錨実習フレーズ　変換時の判断と確認事項

Word 資料（揚投錨実習フレーズ）を `phrases.json` に変換した際の判断をまとめました。
教材として正しいか、内容をご確認ください。

> **注意（2026年12月の変更後）**: 下記の「左舷の削除」と「X・Yを5に変更」は、`phrases_build.py` にも同じ変更を入れてあるので、再生成しても同じ `phrases.json` になります（投錨・抜錨 85問、出入港 44問）。

## 変換結果（2026年12月の変更後）

| 区分 | 原文の行数 | 問題数（展開後） | セット |
| --- | --- | --- | --- |
| 投錨・抜錨（A/B/C） | 55 | 85 | 6（A-1〜A-6） |
| 出入港・当直引き継ぎ（D/E/F） | 31 | 44 | 3（D-1〜D-3） |

変更前は 97 問（7セット）と 56 問（4セット）でした。

見出し行（Anchoring/Weighing Anchor、Describing Traffic Situation、Handing Over the Watch など）と空行は問題にしていません。

## 2026年12月の変更

### 1. 左舷（port/left）の問題を削除し、右舷（starboard/right）だけを残した

左右の一方だけが違う問題が続き、学生から「解く意味がない」と指摘があったため、左舷の問題を削除しました。右舷の問題と、和訳の対応が一致するものだけを対象にしました。

- 削除: 23問（投錨 12問、出入港 11問）
- 残した左舷の問題: 5問
  - 「port」が港を指す2問（`Announce "Man your stations for leaving/entering port."`）
  - 左右で意味が違う3問（`Crossing vessel 3 points on our port bow ...` の2問と、`Vessel 45 degrees on our port bow ...`）。右舷に置き換えると意味が変わるため、残しています。

### 2. 数字の X・Y を 5 に変更（船名は変更しない）

単位の前にある `X`・`Y` だけを `5` に置き換えました（例: `5 shackles on deck`、`Charted depth is 5 meters`、`右舷5ポイント`）。
船名の `X` は、そのまま残しています（例: `X is on our starboard beam.`、`X will cross ahead of us.`）。船名まで 5 にすると、数字の 5 と区別できなくなるためです。

## [ ] の扱い

`[ ]` の中身を、次の2種類に分けて扱いました。

### 1. 意味が変わる選択肢 → 別々の問題に展開

日本語にも対応する選択肢があるものです。例: `X cables [left/right], Sir.` → left と right の2問。
1行に複数の [ ] がある場合は、すべての組み合わせを出題します。

2026年12月の変更後の問題数は、次のとおりです。

| 原文 | 問題数（変更前） | 問題数（変更後） |
| --- | --- | --- |
| Walk [back/out] [P/S/both] anchor(s) [half a shackle/one shackle/until the water's edge]. | 9 | 6（右舷3、both 3） |
| (There is a) [crossing/meeting] vessel X [points/degrees] on our [port/starboard] bow. | 8 | 4（右舷のみ） |
| (There is a) [overtaking/same-way] vessel X [points/degrees] on our [port/starboard] quarter. | 8 | 4（右舷のみ） |
| [We have/There is] [enough/slight/no] [headway/sternway]. | 6 | 6 |

### 2. 言い換え（意味が同じ）→ 1問にまとめ、どれでも正解

日本語訳が1つしかないものは、言い換えと判断しました。問題文には最初の表現を表示し、他の表現で答えても正解にします。

| 原文の [ ] | 理由 |
| --- | --- |
| Walk [back/out] | どちらも「巻き出せ」 |
| [Report/Let me know] | どちらも「知らせ」 |
| [The rudder has no effect,/I cannot steer,] | どちらも「舵効きません」 |
| [We have/There is] | 日本語に区別なし |
| [weight/tension] | どちらも「張り具合」 |
| (becoming/getting) | 日本語に区別なし |
| [weighing anchor/leaving anchorage] | どちらも「抜錨」 |
| [Its/Her]、[It/She] | 日本語に区別なし |
| [opposite/reciprocal] | どちらも「反航船」 |
| [Meeting vessel/Vessel on opposite course] | どちらも「反航船」 |
| [Same-way vessel/Vessel on (the) same course] | どちらも「同航船」 |
| dock / berth（原文の注記「berth も可」） | どちらも「岸壁」 |

### 3. 連動する選択肢

同じ行の [ ] が意味の上で対応しているものは、組み合わせを固定しました（ちぐはぐな問題が出ないようにするため）。

| 原文 | 連動 |
| --- | --- |
| [Engage/Disengage] clutch. Clutch [engaged/disengaged]. | Engage → engaged |
| [Tighten/Loosen] brake. Brake [tightened/loosened]. | 同様 |
| [Release/Apply] stopper. Stopper [released/applied]. | 同様 |
| Its bearing is changing [forward/aft]. It will [cross ahead/pass astern] of us. | forward → cross ahead、aft → pass astern |
| Vessel 45 degrees on our [starboard/port] bow. … We must [give way/stand on]. | starboard → give way、port → stand on（海上衝突予防法第15条の横切り関係に一致） |

## ( ) の扱い

`(of the charted course line)`、`(is)`、`(this is)` などの ( ) は **省略可能な語** として扱いました。
問題文・読み上げには含め、省略して答えても正解にします。日本語の（コースラインの）なども同様です。

## 原文から変更した箇所（ご確認ください）

| 箇所 | 原文 | 変換後 | 理由 |
| --- | --- | --- | --- |
| 投錨指示 | `{P/S] anchor` | `[Port/Starboard] anchor` | 括弧の誤記。P/S は表の注記に従い port/starboard に展開 |
| P/S 全般 | `[P/S/both] anchor(s)` | port anchor / starboard anchor / both anchors | 読み上げ・入力で使えるよう展開（2026年12月に、左舷の問題は削除） |
| 投錨のマイク | `Announce "Man your stations for …` | 閉じの `"` を追加 | 引用符の閉じ忘れ。なお判定では引用符の有無を問いません |
| Make fast | 和訳「メイクファーストポートケーブル」 | 右舷版「メイクファーストスターボードケーブル。」のみ残す | 2026年12月に左舷版を削除。原文の和訳は左舷のみで、右舷と応答部分（cable made fast, Sir.）の訳はありません。**和訳を補っていただくことをおすすめします** |
| 船長の発言 | 和訳末尾「(船長の発言）」 | 問題の見出しに補足として表示 | 訳文ではなく注記のため |
| 横切り船の引き継ぎ | 「本船の前を[横切り・船尾をかわり]ます」 | 「本船の[前を横切り/船尾をかわり]ます」 | 展開したときに「本船の前を船尾をかわります」とならないようにするため |
| 交通状況の3行 | 「左舷・右舷　Xポイント・度に横切り船・反航船です」 | 選択肢ごとに組み立て直し | 原文の和訳には [ ] がなく、語順も英文と異なるため |
| 追い越し船 | `(There is a) overtaking vessel` | `There is an overtaking vessel` | 冠詞の誤り。原文どおりの `a` でも正解にしています |
| 許可を求める | `May I have permission to V.` | 末尾を `?` に | 疑問文のため。判定には影響しません |
| 汐路丸 | `Shioji-Maru` | そのまま | `Shiojimaru`、`Shioji Maru` と書いても正解にしています |

## そのままにした箇所

- **V**：原文どおり記号のまま出題します。
- **「舵効きません」**：2つの英文（She is not answering the wheel / The rudder has no effect）が同じ和訳です。英訳問題ではどちらで答えても正解にしました。
- **和訳の表現**：「おもて、こちら船橋。Vする許可を求めている。了解。」など、原文の和訳はそのまま使っています。
- **X・Y**：2026年12月に、数字の X・Y だけを `5` に変更しました（前は原文どおり記号のまま）。船名の X・Y は変更していません。

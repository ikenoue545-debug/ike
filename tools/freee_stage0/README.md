# v4.6 段階0：freee の開発用テスト事業所で動きを確かめる

実データのない **開発用テスト事業所** で、取引の登録・消込・取り消しの動きを確かめるツールです。結果は v4.6 設計書（第2版）の「未確認」1〜5 に戻し、段階2（承認して登録）の作り方を決めます。

## 準備（池上さんが行う）
1. テスト事業所を作る：https://app.secure.freee.co.jp/developers/start_guides/new_company
2. 段階0専用のアプリを作る：https://app.secure.freee.co.jp/developers/applications →「新規追加」。作る先はテスト事業所
   - 権限：取引・口座（明細）・ファイルボックスの参照と更新
   - コールバックURL：`http://127.0.0.1:8765/callback`
   - 今の「読むだけ」のアプリとは**別**にする

## 実行（いちばん簡単：アプリを作らない）
テスト事業所を作ったあとの開発者ページ「開発用テスト事業所ID・アクセストークン」に出るアクセストークンをそのまま使えます（約6時間有効）。
```
python tools\freee_stage0\stage0.py --token --out C:\Users\ikeno\Downloads\stage0_result
```
アクセストークンを貼り付け → 事業所の ID・事業所名・「テスト事業所です」を入力。

## 実行（段階0専用アプリを作った場合）
```
cd C:\Users\ikeno\Downloads\ike-review
python tools\freee_stage0\stage0.py --out C:\Users\ikeno\Downloads\stage0_result
```
1. Client ID と Client Secret を入力（画面に表示せず、保存もしない）
2. ブラウザで freee にログインし、**テスト事業所だけ**を選んで許可
3. 事業所の ID・事業所名・「テスト事業所です」を入力
4. 1〜2分で終わります。結果は `stage0_result.json`（トークン・Client Secret は書かない）

## 守り
- 書き込み・削除は、この実行で作ったテスト用の口座「v46段階0テスト（自動で消します）」・明細・取引（管理番号 `v46-s0-`）・証憑だけ。終わったら全部消す。消せなかったものは画面と結果の `cleanup.leftovers` に出る
- 送る `company_id` は、確かめた事業所と同じでなければ止まる
- 取引が200件を超える事業所、銀行・カードと同期している口座がある事業所では止まる（実データの事業所の取り違え防止）
- 通信先は freee の公式ドメインだけ（tools/freee_fetch と同じ通信の部品）

テスト：`python -I -m unittest discover -s tools/freee_stage0/tests`（通信しない）

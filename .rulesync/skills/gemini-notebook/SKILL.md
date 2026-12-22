---
name: gemini-notebook
description: >-
  Use when a task needs to put material into Gemini Notebook (formerly
  NotebookLM), such as adding local files, web pages, or YouTube videos as
  sources, creating a notebook, or listing notebooks and the processing state
  of their sources. Calls the official REST API with the user's Application
  Default Credentials. The API cannot ask a notebook questions, generate audio
  or reports, or delete anything.
---

# Gemini Notebook

Gemini Notebook の REST API を、ユーザーの Application Default Credentials（以下、ADC）で呼び出し、ノートブックの作成、ソースの投入、処理状態の確認を実行する。

ノートブックへの質問、音声やレポートの生成、ノートブックとソースの削除は、API が提供していない。これらを依頼された場合は、[Gemini Notebook](https://notebook.google.com/) の画面での操作をユーザーへ依頼する。

## 前提

この Skill は、`google-web-analytics` の付属スクリプト `google-api.mjs` と、同 Skill と共用する ADC を用いる。スクリプトの使い方は[API の呼び出し](../google-web-analytics/SKILL.md#api-の呼び出し)を参照のこと。

アクセストークンの取得または ADC のスコープの確認に失敗した場合は、[認証の準備](../google-web-analytics/references/setup.md)の「診断」に従って原因を特定し、不足している手順をユーザーへ提示する。

API は個人の Google アカウントのみに対応する。ユーザーがそのアカウントで Gemini Notebook を一度も開いていない場合は、ノートブックの作成が HTTP 404 で失敗するため、画面へのログインをユーザーへ依頼する。

## 操作

ノートブックの一覧取得、ノートブックの作成、ソースの一覧取得、URL の投入、ファイルの投入を、順に次のコマンドで実行する。ノートブックの一覧取得と作成の応答では、`name` に `notebooks/<ID>` の形式の値が返されるため、URL の該当部分をその値に置き換える。

```bash
node <Skill のディレクトリ>/../google-web-analytics/scripts/google-api.mjs GET "https://notebook.googleapis.com/v1/notebooks?pageSize=100"
node <Skill のディレクトリ>/../google-web-analytics/scripts/google-api.mjs POST https://notebook.googleapis.com/v1/notebooks --body '{"displayName":"<表示名>"}'
node <Skill のディレクトリ>/../google-web-analytics/scripts/google-api.mjs GET "https://notebook.googleapis.com/v1/notebooks/<ID>/sources?pageSize=100"
node <Skill のディレクトリ>/../google-web-analytics/scripts/google-api.mjs POST https://notebook.googleapis.com/v1/notebooks/<ID>/sources --body '{"webContent":{"url":"<URL>"}}'
node <Skill のディレクトリ>/../google-web-analytics/scripts/google-api.mjs POST https://notebook.googleapis.com/upload/v1/notebooks/<ID>/sources:upload --upload-file <ファイルのパス> --content-type <MIME タイプ>
```

一覧取得の応答に `nextPageToken` が含まれる場合は、その値を `pageToken` に指定して残りを取得する。ファイルの投入では、ファイル名がソースの表示名になる。

対応するファイル形式と MIME タイプ、容量と件数の上限は[ソースの公式文書](https://developers.google.com/notebook/docs/sources)で確認する。例にない操作の形式や、例のとおりに実行しても HTTP 400 または 404 で失敗する場合の仕様の変更は、[API の定義](https://notebook.googleapis.com/$discovery/rest?version=v1)で確認する。

## ソースの投入

投入した資料は Google へ送信され、API では削除できない。次の手順で投入する。

1. 投入する資料を定める。対象は、ユーザーが指定した資料と、指定した条件に該当する資料に限る。ユーザーが個別に指定していない手元のファイルを含む場合は、対象の一覧と投入先のノートブックをユーザーへ提示し、承認を得ること。公開されている Web ページと YouTube 動画の選定には、承認を要しない
2. ソースの一覧を取得し、同じ表示名のファイルまたは同じ URL が既に登録されている場合は、その資料を投入対象から除く。同じ資料を再び投入すると、ソースが重複する。内容を更新したファイルを投入する場合は、画面で古いソースを削除するようユーザーへ依頼する
3. 資料を 1 件ずつ投入する。HTTP 429 で失敗した場合は、応答の `retryDelay` が示す時間だけ待ってから再実行する。応答を受け取れずに失敗した場合は、ソースの一覧で未投入であることを確認してから再実行する
4. ソースの一覧で、投入した資料の `state` が `PROCESSING` から `ACTIVE` に変わったことを確認する。`FAILED` の場合は、`error` に示された理由をユーザーへ報告する

URL には、ログインなしで閲覧できる `https` の Web ページか、字幕のある YouTube 動画を指定する。Google Drive と Google ドキュメントの URL は API が拒否するため、ファイルとして保存した資料を投入する。

## 認証情報の扱い

- アクセストークンを取得するコマンド（`gcloud auth application-default print-access-token` など）を直接実行してはならない。アクセストークンは付属スクリプトの内部でのみ処理される
- ADC ファイル（`application_default_credentials.json`）や OAuth クライアントの JSON ファイルの内容を読み取ってはならない

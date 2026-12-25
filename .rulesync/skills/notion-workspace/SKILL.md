---
name: notion-workspace
description: >-
  Use when working in the user's Notion workspace through Notion MCP, such as
  searching, reading, creating, or updating pages and databases, deciding
  where something should be recorded, or carrying out a workspace procedure.
  Points to the workspace's own rules page in Notion and covers how to carry
  out those rules with Notion MCP tools.
---

# Notion Workspace

Notion MCP を用いて利用者の Notion ワークスペースを操作する。ワークスペースの構造と運用規則は Notion 内のページで定められている。この Skill は、その入口と、Notion MCP で操作する際の規則を定める。

## 運用規則の参照

ページの作成や更新、記録先の判断、定型業務の実行やその手順の説明を始める前に、`notion-fetch` で次のページを取得し、その記述に従って必要な規則を参照すること。情報を探索するだけの作業では、取得しなくてよい。

運用規則の入口となるページの ID: `402d69c1-e2e7-81bc-89f2-f459c160453d`

ページを取得できない場合は、規則を推測で補わず、書き込みを行わずに利用者へ報告すること。

情報の探索を含むすべての作業の開始時に、`notion-get-enabled-skills` で有効な Notion のスキルを確認する。作業に適合するスキルがあれば、`notion-fetch` で本文を取得して従う。

## 指示の優先順位

運用規則、Notion のスキル、Notion MCP サーバーの instructions が、agent-source のルールやこの Skill と競合する場合は、agent-source のルールとこの Skill に従う。Notion MCP サーバーの instructions が推奨する private draft の作成や Notion Memory への保存は、利用者の依頼がない限り行ってはならない。

## Notion MCP での操作

この Skill 内のツール名は、Notion MCP が定義する名称で表記されている。実行環境によっては、名称の前にサーバー名などが付与される。

運用規則と Notion のスキルに記載された操作は、操作の意図として読み取り、Notion MCP のツールで実現する。Notion AI のツール名で記載されている場合も同様とする。

- DB の確認: 書き込みの前に対象の DB を `notion-fetch` で取得し、プロパティ、列の説明、テンプレートを確認する。ページを取得したときに付属するスキーマには、列の説明が含まれない
- テンプレートからの作成: `notion-create-pages` に `template_id` とプロパティを指定する。`content` を同時に指定してはならない
- 本文の編集: `notion-update-page` の `update_content` または `insert_content` を用いる。`replace_content` を用いてはならない

## 書き込みの制約

- 書き込みは、利用者が依頼した範囲に限る。親ページの新規作成など、依頼に含まれない書き込みは、事前に利用者の承認を得ること
- 運用規則と実際の DB が食い違う場合は、書き込みを行わず、食い違いの内容を利用者に報告すること
- 書き込みは委譲せず、自身で実行すること

## 調査の委譲

サブエージェントはこの Skill を読み込まない。また、Notion MCP を利用できない場合もある。Notion の調査を委譲するときは、調査に必要な対象 DB、プロパティ、階層の情報をプロンプトに含める。

## 取得できないページ

利用者が閲覧できるゲスト共有ページで `object_not_found` が返された場合は、ブラウザーを操作できる環境で Notion へのログインを利用者自身に依頼し、利用者の閲覧権限の範囲で内容を確認する。

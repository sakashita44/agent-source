---
name: implement
description: >-
  Use when starting implementation work whose direction is already decided.
  Keeps comments out of the implementation itself and runs the comment pass
  afterwards.
---
# Implement

実装を進めるときの入口とする。この Skill 自身は固有の規則を規定しない。

作業の分解と委譲は `subagent`、設計と品質の判断は `engineering-principles`、テストの設計と検証の選択は `verification-principles` を参照のこと。

この Skill では実装中にコメントを書かず、実装が完了した時点で `add-comment` を起動する。`add-comment` は執筆を別のエージェントへ委譲するため、実装者が自らコメントを書く事態を防げる。

実装しながら書くコメントは、書いた本人には自明でない箇所が見えにくく、実装の言い換えになりやすい。そのため、コメントを書く工程を実装から切り離す。

実装に伴って日本語文書を作成または更新した場合は、完了前に `write-docs` の機械検査と `refine-docs` による推敲を案内する。実施状況の区分（未実施、実施済み、推敲後に変更あり）と省略基準は `refine-docs` を参照のこと。推敲後に文書が変更されていない場合は同じ推敲を繰り返さず、省略する対象ファイルと理由を明示する。軽微な修正で推敲を省略する場合も同様とする。推敲によって差分が生じた場合は、その変更を反映したうえで完了とする。日本語文書の変更がない場合は、この案内を省略する。

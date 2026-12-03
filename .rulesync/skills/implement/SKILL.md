---
name: implement
description: >-
  Use before the first edit of any work that writes or changes code, tests, or
  configuration, such as adding a feature, fixing a bug, adding or changing
  tests, or reworking existing code, even when the request names only a small
  task. Lists the guarantees the change must keep before writing code, keeps
  comments out of the implementation itself, and runs the comment pass
  afterwards.
---
# Implement

実装を進めるときの入口とする。この Skill 自身は固有の規則を規定しない。

作業の分解と委譲は `subagent`、設計と品質の判断は `engineering-principles`、テストの設計と検証の選択は `verification-principles` を参照のこと。

## 着手時のテストの検討

1. 新たに守る保証と変える意向を列挙し、作業前の計画に含めてユーザーに提示する
2. 公開契約を新設または変更する場合で、仕様に未確定の期待値が残る疑いがあるか、すでに実装を読んでいるときは、検証すべき契約と期待値を決められない箇所の列挙を委譲する。委譲先の選択は `subagent` に従い、仕様と公開インターフェースのみを渡し、実装は渡してはならない。実装を読んだ後では、実装の現状を仕様と取り違えやすい
3. 期待値を決められない箇所は、`verification-principles` に従ってユーザーに確認してから、テストの期待値にする

## コメントの工程

この Skill では実装中にコメントを書かず、実装が完了した時点で `add-comment` を起動する。`add-comment` は執筆を別のエージェントへ委譲するため、実装者が自らコメントを書く事態を防げる。

実装しながら書くコメントは、書いた本人には自明でない箇所が見えにくく、実装の言い換えになりやすい。そのため、コメントを書く工程を実装から切り離す。

## 文書の検査と推敲

実装に伴って日本語文書を作成または更新した場合は、完了前に `write-docs` の機械検査と `refine-docs` による推敲を案内する。推敲後に変更がない文書は繰り返さず、軽微な修正とあわせて省略する対象ファイルと理由を明示する。

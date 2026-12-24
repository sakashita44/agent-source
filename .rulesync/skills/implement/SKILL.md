---
name: implement
description: >-
  Use before the first edit of any work that writes or changes code, tests, or
  configuration, such as adding a feature, fixing a bug, adding or changing
  tests, or reworking existing code, even when the request names only a small
  task. Lists the guarantees the change must keep before writing code, keeps
  comments out of the implementation itself, and runs the test review and, when
  the change depends on facts the code does not show, the comment pass afterwards.
---
# Implement

実装を進める際の入口として、この Skill を用いる。着手時と完了時に実行する工程とその順序はこの Skill に定め、各工程の判断基準は参照先の Skill に定める。

作業の分解と委譲は `subagent`、設計と品質の判断は `engineering-principles`、テストの設計と検証の選択は `verification-principles` を参照のこと。Issue に沿って実装する場合の実装方針の論拠は、`engineering-principles` の「問題の設定」に従う。

## 着手時のテストの検討

1. 新たに守る保証と、変える意向を列挙し、作業前の計画に含めてユーザーに提示する。列挙する保証は、実施する変更が影響するものに限る。Issue の完了条件や受け入れ条件として示されたものを含め、end-to-end の条件は書き写さず、担い手（製品、外部ツール、実行基盤）ごとに分解してから、製品が担う部分を保証として列挙する。各保証には、それが破れたときに誰が何を失うかを添える。非対話での実行などで作業前にユーザーに提示できない場合も、列挙を省略してはならない。列挙した内容は完了時の報告に含める
2. 公開契約を新設または変更する際、仕様に未確定の期待値が残る疑いがあるか、すでに実装を読んでいる場合は、検証すべき契約と、期待値を決められない箇所の列挙を委譲する。列挙する各契約には、担い手と、その契約が破れたときに誰が何を失うかを添えさせる。委譲先の選択は `subagent` に従う。委譲先には仕様と公開インターフェースのみを渡し、実装は渡してはならない。実装を読んだ後では、実装の現状を仕様と取り違えやすい
3. 期待値を決められない箇所については、`verification-principles` に従ってユーザーに確認してから、テストの期待値を定める

実装中にコメントを書いてはならない。実装者には、他の読み手にとって自明でない箇所が見えにくい。そのため、実装しながら書くコメントは実装の言い換えになりやすい。

## 完了時の工程

実装の完了後、次の工程を順に実行する。

1. テストを追加、変更、削除した場合、または公開契約もしくは既存の意向を変更した場合は、`review-tests` を起動する
2. コードの変更が、コードからは読み取れない外部の事情（外部仕様、ライブラリやプラットフォームの挙動、性能や処理順序の制約など）に依存する場合、または依存するかを判断できない場合は、`add-comment` を起動する
3. 日本語文書を作成または更新した場合は、`write-docs` の機械検査と `refine-docs` による推敲を案内する。推敲後に変更がない文書は繰り返さず、軽微な修正とあわせて省略する対象ファイルと理由を明示する

`review-tests` は、条件に該当する限り、変更が小さい場合でも、指摘がないと見込んだ場合でも起動しなければならない。テストの弱点の有無を、実装の経緯を持たない委譲先に判断させる工程である。実装者が要否を判断して省略すると、工程の前提が崩れる。

`add-comment` を起動しなかった場合は、その旨と理由を報告する。

## 報告

完了時に、次の内容を報告する。

- 着手時に列挙した、守る保証と変える意向
- 守る保証のうち、テストで検証した範囲と検証していない範囲
- 完了時の工程ごとの結果。委譲に必要な権限がないなどで実行できなかった工程があれば、その工程と理由

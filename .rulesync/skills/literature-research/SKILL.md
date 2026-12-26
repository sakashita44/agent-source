---
name: literature-research
description: >-
  Use when searching academic literature, verifying DOIs and bibliographic
  metadata, tracing forward or backward citations, inspecting citation contexts
  and intents, or locating open-access full text. Works standalone for targeted
  lookups and alongside deep-research for comprehensive literature reviews.
---
# Literature Research

学術データベースの公開 API や手元の文献資産を用い、書誌情報の照合、条件検索、引用探索、オープンアクセス（以下、OA）の原文取得を行う。

複数ラウンドの調査計画と出典検証を伴う文献レビューでは、進行と検証に `deep-research` を用い、学術情報源の検索手段としてこの Skill を併用する。単発の論文検索、DOI 照合、引用確認では、この Skill を単独で用いてよい。

## 利用可能な経路と使い分け

目的に応じて次の公開 API から経路を選択する。仕様の詳細は各公式ドキュメントを参照すること。

| 情報源 | 主な用途 | 認証・登録 | 公式仕様 |
| --- | --- | --- | --- |
| OpenAlex | 分野横断検索、前方・後方引用探索、著者・機関・トピックの構造化フィルタ、OA 状態と PDF リンクの取得 | 無料 API キーが実質必須（無認証は利用枠が極小で、cursor 不可） | [OpenAlex API](https://developers.openalex.org/) |
| Crossref | DOI の実在検証、正規書誌メタデータの取得、撤回・訂正の確認 | 不要（`mailto` または `User-Agent` に連絡先を付与する Polite Pool を推奨） | [Crossref REST API](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) |
| Semantic Scholar | 引用意図（`Background`、`Method`、`Result`）、引用文脈（`contexts`）、影響度、類似論文の推薦、1 文要約（`tldr`） | 無料 API キーを推奨（無認証は共有枠で HTTP 429 が頻発） | [Semantic Scholar API](https://api.semanticscholar.org/api-docs/graph) |
| Europe PMC | 生命科学・医学・バイオメカニクス系の JSON 検索、プレプリントの横断検索、OA 全文 XML の取得 | 不要 | [Europe PMC REST API](https://europepmc.org/RestfulWebService) |
| PubMed（NCBI E-utilities） | 厳密な PubMed 検索構文（MeSH タグなど）が必要な場合の検索 | 任意（`tool` と `email` は必須。無認証は 3 req/s、無料 API キーは 10 req/s） | [NCBI E-utilities](https://www.ncbi.nlm.nih.gov/books/NBK25497/) |
| arXiv | 情報・機械学習・制御・物理・数学の査読前プレプリント検索、PDF・ソースの取得 | 不要（3 秒間隔・単一接続） | [arXiv API](https://info.arxiv.org/help/api/user-manual.html) |

## API ごとの注意点

- OpenAlex
  - 著者名、機関名、ジャーナル名、トピック名は文字列のまま `/works` で検索せず、先に `/authors`、`/institutions`、`/sources`、`/topics`（または ORCID や ROR）で ID を解決してから `filter=` で絞り込む
  - 単体の ID や DOI による取得、および `filter=` による一覧取得を優先し、`select=` と `per_page=100` で消費クレジットと応答サイズを抑える
  - 抄録は平文ではなく `abstract_inverted_index` で返されるため、位置順に復元して読む
  - 同一属性の AND 条件に `+` を用いると URL エンコードで失敗しやすいため、属性名をカンマ区切りで繰り返す
- Crossref
  - 引用を確定する前に、`/v1/works/{doi}` が `200 OK` を返すことを確認し、タイトル、著者、発行年を照合する
  - 抄録には JATS XML タグが混在し、著作権の都合で欠損も多い
- Semantic Scholar
  - 既定の応答は最小限の項目しか含まないため、`fields=` に必要な項目（`abstract`、`tldr`、`openAccessPdf`、`citationCount`、`externalIds`、`contexts`、`intents`、`isInfluential` など）を明示する
  - 複数件を取得する際は 1 件ずつの個別取得を避け、`POST /graph/v1/paper/batch`（最大 500 件）を用いる。無料 API キーの利用時も 1 req/s の上限（1.1 秒以上の間隔）を守る
- Europe PMC・PubMed
  - 通常の生命科学・医学分野の検索では Europe PMC を優先し、`format=json&resultType=core` で抄録、MeSH、PMCID、OA 状態を一度に取得する。OA 原文は `/{PMCID}/fullTextXML` で取得できる
  - PubMed の `efetch` は JSON に対応しておらず、XML またはテキストのみを返す。`esearch` の後は、JSON に対応した `esummary` を用いるか、`efetch` の XML を解析する
- arXiv
  - エンドポイントには `https://export.arxiv.org/api/query` を用い、並列取得や連続リクエストを行わず、3 秒以上の間隔を保つ
  - クエリが不正な場合でも HTTP 200 が返され、Atom XML 内の `<entry><title>Error</title>` にエラーが示されるため、HTTP ステータスだけでなく `<title>` を必ず確認する
  - arXiv の論文はプレプリントであるため、出版版（VoR）や更新版の有無を OpenAlex や Crossref で確認する

## 運用とクローズド論文の境界

- API キーの確認: 認証を要する API（OpenAlex、Semantic Scholar、認証付きの PubMed）を用いる際は、`bitwarden-vault` などで該当する API キーの有無を確認する。キーが見つからない場合や `bitwarden-vault` を利用できない場合は、項目名の推測や無断での代替経路への切り替えを行わず、不足している API キーを示してユーザーへ方針を確認する
- 認証付き API の実行: 認証を要する API を `bitwarden-vault` 経由で呼び出す際は、API キーを標準入力から受け取る付属スクリプトを実行し、結果を `--out` で指定したファイルから読み取る。複数リクエストは `--requests`（JSON 配列ファイル）にまとめて渡す。1 回の実行中はメモリ上の API キーが再利用される。API キーを会話やファイルへ出力してはならない

  ```bash
  node <bitwarden-vault のディレクトリ>/scripts/bw-vault.mjs send command --client <製品名> --item <項目名> --reason <説明> -- node <Skill のディレクトリ>/scripts/literature-api.mjs --provider openalex --requests <リクエスト JSON> --out <出力 JSON>
  ```

  `--provider` には `openalex`、`semantic-scholar`、`ncbi` のいずれかを指定する。単発実行では `--requests` の代わりに `--url <URL>`（POST リクエストでは `--method POST` と `--body-file <JSON ファイル>`）を指定する。`--requests` に指定するリクエスト JSON には、`{"url": "...", "method": "GET|POST", "body": {...}, "id": "..."}` の配列を記述する（`method`、`body`、`id` は任意）。付属スクリプトは指定プロバイダの公式エンドポイント以外への送信と HTTP リダイレクトの自動追従を拒否し、応答とエラー出力に含まれる秘密値をマスクする
- 手元資産と接続済みツールの併用: 実行環境に手元の文献管理ライブラリ、ローカル PDF、または接続済みの学術 MCP が存在する場合は、クローズド論文の確認や手元の文献の検索に併用する
- クローズド論文の境界: 出版社の著作権により、公開 API ではクローズド論文の本文だけでなく抄録も欠損する場合がある。OA 経路（OpenAlex の `best_oa_location`、Semantic Scholar の `openAccessPdf`、Europe PMC の `fullTextXML`、arXiv など）で合法な公開版を探し、取得できない場合は推測で補完せず、「抄録のみ確認」または「本文未確認」と明記する。ペイウォールの回避や無断スクレイピングを行ってはならない

## 文献集合の分析

引用関係の傾向や研究分野の構造を把握したい場合は、取得した引用データから共引用、書誌結合、クラスタ、時系列推移を既存の実行環境で分析してよい。ただし、引用関係の欠損、取得範囲、起点論文への依存性に留意し、ネットワーク上の空白をそのまま研究の新規性とみなしてはならない。

## 書誌品質と証拠水準

- 書誌情報の正確性: タイトル、著者、発行年、DOI、arXiv ID、PMID は必ず API の実際の応答または原文から転記し、記憶で補完してはならない
- 証拠水準の区別: 査読済み論文とプレプリント、原著論文とレビュー論文、全文の確認と抄録のみの確認を明確に区別し、撤回（`is_retracted` など）の有無を確認する。研究上の具体的な主張や数値は、可能な限り原文で確認する

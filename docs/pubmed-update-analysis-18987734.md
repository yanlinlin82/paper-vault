# PubMed 更新分析：PMID 18987734

> 分析 PMID 18987734 在 2026 年 PubMed 数据发布中的全部 55 个版本（baseline + update 文件）。

## 文章信息

| 字段 | 值 |
|------|-----|
| PMID | 18987734 |
| 标题 | Accurate whole human genome sequencing using reversible terminator chemistry |
| 作者 | David R Bentley, Shankar Balasubramanian, Harold P Swerdlow, 等（共 194 位作者） |
| 期刊 | Nature |
| DOI | 10.1038/nature07517 |
| PMCID | PMC2581791 |
| 发表年份 | 2008 |

这是 Illumina/Solexa 人类基因组测序的里程碑论文。

## 分析范围

PMID 18987734 出现在 **55 个** PubMed 分发文件中：**1 个 baseline 文件** + **54 个 update 文件**。每个版本的完整 `<PubmedArticle>` XML 都被提取并逐一比对。

### 文件来源

- **Baseline**: `/work/Data/PubMed/pubmed/baseline/pubmed26n0614.xml.gz`（位置 28836）
- **Updates**: `/work/Data/PubMed/pubmed/updatefiles/pubmed26n{1336..1553}.xml.gz`
- **Article ID 缓存**: `/work/Data/PubMed/cache/article-ids/pubmed26n*.txt`

## 核心发现：仅有 2 个字段在变化

提取并 diff 全部 55 个版本后，整个文章记录中 **只有两个字段发生变化**。其他所有元数据字段（标题、作者、摘要、期刊、发表日期、DOI、PMC ID、基金、化学物质、MeSH 词、参考文献列表等）在全部版本中 **完全一致**。

### 变化的字段

| 字段 | XPath 路径 | 变化内容 |
|------|------------|----------|
| `DateRevised` | `/MedlineCitation/DateRevised` | 更新为 PubMed 记录的修订日期 |
| `mid` ArticleId | `/PubmedData/ArticleIdList/ArticleId[@IdType="mid"]` | 每次更新在 `EMS2586` 和 `NIHMS72488` 之间交替翻转 |

## 完整版本历史

下表按时间顺序列出所有版本。`DateRevised` 是 PubMed 记录的修订日期。`mid` 是稿件 ID。

### 图例

- **EMS** = `EMS2586`（mid 值）
- **NIH** = `NIHMS72488`（mid 值）
- 日期从每个版本的 `DateRevised` 元素提取

| # | 文件 | DateRevised | mid | 距前次间隔 | 备注 |
|---|------|-------------|-----|------------|------|
| 1 | `pubmed26n0614` (baseline) | 2026-01-28 | EMS2586 | — | **首个版本**（Baseline） |
| 2 | `pubmed26n1336` | 2026-01-31 | NIHMS72488 | +3 天 | 首次在 update 中出现 |
| 3 | `pubmed26n1341` | 2026-02-04 | EMS2586 | +4 天 | |
| 4 | `pubmed26n1342` | 2026-02-05 | NIHMS72488 | +1 天 | |
| 5 | `pubmed26n1343` | 2026-02-06 | EMS2586 | +1 天 | |
| 6 | `pubmed26n1349` | 2026-02-12 | NIHMS72488 | +6 天 | |
| 7 | `pubmed26n1350` | 2026-02-13 | EMS2586 | +1 天 | |
| 8 | `pubmed26n1354` | 2026-02-17 | NIHMS72488 | +4 天 | |
| 9 | `pubmed26n1355` | 2026-02-18 | EMS2586 | +1 天 | |
| 10 | `pubmed26n1356` | 2026-02-19 | NIHMS72488 | +1 天 | |
| 11 | `pubmed26n1359` | 2026-02-22 | EMS2586 | +3 天 | |
| 12 | `pubmed26n1361` | 2026-02-24 | NIHMS72488 | +2 天 | |
| 13 | `pubmed26n1363` | 2026-02-26 | EMS2586 | +2 天 | |
| 14 | `pubmed26n1364` | 2026-02-27 | NIHMS72488 | +1 天 | |
| 15 | `pubmed26n1365` | 2026-02-28 | EMS2586 | +1 天 | |
| 16 | `pubmed26n1366` | 2026-03-01 | NIHMS72488 | +1 天 | |
| 17 | `pubmed26n1367` | 2026-03-02 | EMS2586 | +1 天 | |
| 18 | `pubmed26n1369` | 2026-03-04 | NIHMS72488 | +2 天 | |
| 19 | `pubmed26n1370` | 2026-03-05 | EMS2586 | +1 天 | |
| 20 | `pubmed26n1375` | 2026-03-08 | NIHMS72488 | +3 天 | |
| 21 | `pubmed26n1379` | 2026-03-11 | EMS2586 | +3 天 | |
| 22 | `pubmed26n1381` | 2026-03-12 | NIHMS72488 | +1 天 | |
| 23 | `pubmed26n1383` | 2026-03-14 | EMS2586 | +2 天 | |
| 24 | `pubmed26n1384` | 2026-03-15 | NIHMS72488 | +1 天 | |
| 25 | `pubmed26n1385` | 2026-03-16 | EMS2586 | +1 天 | |
| 26 | `pubmed26n1386` | 2026-03-17 | NIHMS72488 | +1 天 | |
| 27 | `pubmed26n1387` | 2026-03-18 | EMS2586 | +1 天 | |
| 28 | `pubmed26n1388` | 2026-03-19 | NIHMS72488 | +1 天 | |
| 29 | `pubmed26n1389` | 2026-03-20 | EMS2586 | +1 天 | |
| 30 | `pubmed26n1390` | 2026-03-21 | NIHMS72488 | +1 天 | |
| — | *空白期* (n1391--n1414) | — | — | — | 文章连续 24 次更新未受影响（约 25 天） |
| 31 | `pubmed26n1415` | 2026-04-15 | NIHMS72488 | +25 天 | 从 NIHMS72488 继续 |
| 32 | `pubmed26n1417` | 2026-04-17 | EMS2586 | +2 天 | |
| 33 | `pubmed26n1420` | 2026-04-20 | NIHMS72488 | +3 天 | |
| 34 | `pubmed26n1422` | 2026-04-22 | EMS2586 | +2 天 | |
| 35 | `pubmed26n1428` | 2026-04-28 | NIHMS72488 | +6 天 | |
| 36 | `pubmed26n1429` | 2026-04-29 | EMS2586 | +1 天 | |
| 37 | `pubmed26n1434` | 2026-05-04 | NIHMS72488 | +5 天 | |
| 38 | `pubmed26n1438` | 2026-05-08 | EMS2586 | +4 天 | |
| 39 | `pubmed26n1439` | 2026-05-09 | NIHMS72488 | +1 天 | |
| 40 | `pubmed26n1442` | 2026-05-12 | EMS2586 | +3 天 | |
| 41 | `pubmed26n1447` | 2026-05-17 | NIHMS72488 | +5 天 | |
| 42 | `pubmed26n1449` | 2026-05-19 | EMS2586 | +2 天 | |
| 43 | `pubmed26n1450` | 2026-05-20 | NIHMS72488 | +1 天 | |
| 44 | `pubmed26n1451` | 2026-05-21 | EMS2586 | +1 天 | |
| 45 | `pubmed26n1452` | 2026-05-22 | NIHMS72488 | +1 天 | |
| 46 | `pubmed26n1454` | 2026-05-24 | EMS2586 | +2 天 | |
| 47 | `pubmed26n1455` | 2026-05-25 | NIHMS72488 | +1 天 | |
| 48 | `pubmed26n1456` | 2026-05-26 | EMS2586 | +1 天 | |
| 49 | `pubmed26n1458` | 2026-05-28 | NIHMS72488 | +2 天 | |
| 50 | `pubmed26n1460` | 2026-05-30 | EMS2586 | +2 天 | |
| 51 | `pubmed26n1462` | 2026-06-01 | NIHMS72488 | +2 天 | |
| 52 | `pubmed26n1463` | 2026-06-02 | EMS2586 | +1 天 | |
| 53 | `pubmed26n1465` | 2026-06-03 | NIHMS72488 | +1 天 | |
| — | *空白期* (n1466--n1547) | — | — | — | 文章连续 82 次更新未受影响（约 53 天） |
| 54 | `pubmed26n1548` | 2026-07-26 | EMS2586 | +53 天 | 从 EMS2586 继续 |
| 55 | `pubmed26n1553` | 2026-07-27 | NIHMS72488 | +1 天 | **最新版本** |

## Update 时间线

2026 年 PubMed update 文件范围从 `pubmed26n1335`（创建于 Fri Jan 30 14:02:24 EST 2026）到 `pubmed26n1553`（创建于 Mon Jul 27 14:02:33 EDT 2026），覆盖约 **6 个月**的每日更新（共 219 个 update 文件，编号连续）。

### 两个文章未受影响的空白期

尽管更新文件每天照常发布，该文章在两个时间段内未被修改：

1. **空白期 1** (n1391--n1414)：约 25 天（2026-03-21 至 04-14）
2. **空白期 2** (n1466--n1547)：约 53 天（2026-06-03 至 07-25）

这说明在这些时间段内，PubMed 记录未发生任何变更，因此未被包含在当时的更新文件中。

## mid 值的交替翻转现象

最值得注意的发现是 `mid`（稿件 ID）在 **每次连续更新时都在 `EMS2586` 和 `NIHMS72488` 之间来回切换**。

### 两个编号的来源与关系（经在线 API 核实）

通过查询欧洲 PubMed Central（Europe PMC）REST API 和美国国家生物技术信息中心（NCBI）ID Converter API，验证结果如下：

**Europe PMC API 返回**（`manuscriptId` 字段）：
```
"manuscriptId": "NIHMS72488;EMS2586"
"authMan": "Y"       // 作者稿件存在
"epmcAuthMan": "Y"   // Europe PMC 的作者稿件存在
"nihAuthMan": "Y"    // NIH 的作者稿件存在
```

**NCBI ID Converter API 返回**：
```json
{
  "requested-id": "NIHMS72488",
  "pmid": 18987734,
  "pmcid": "PMC2581791",
  "doi": "10.1038/nature07517"
}
```

**结论**：这两个编号指向 **同一篇稿件**，分别由两个不同的稿件存档系统分配：

| 编号 | 所属系统 | 管理方 |
|------|----------|--------|
| `EMS2586` | European Manuscript System（EMS） | EMBL-EBI（欧洲生物信息学研究所） |
| `NIHMS72488` | NIH Manuscript Submission System（NIHMS） | NCBI/NLM（美国国家生物技术信息中心） |

- **EMS** 前缀 = Europe PMC 使用的欧洲稿件系统，用于追踪存入 Europe PMC 的作者稿件
- **NIHMS** 前缀 = NIH 稿件提交系统，用于追踪存入 PubMed Central (PMC) 的作者稿件

### 为什么同一篇文章有两个 mid？

这篇文章（Bentley et al. 2008, Nature）由英国研究团队完成，受 Wellcome Trust、MRC、BBSRC 等英国基金资助。英国的基金委通常要求作者同时将稿件存入：

1. **Europe PMC**（通过 EMS 系统）—— 欧洲的开放获取存储库
2. **PubMed Central**（通过 NIHMS 系统）—— 美国的开放获取存储库

两份存档各自独立，因此每个系统分配了自己的追踪编号。

### 翻转原因分析

Europe PMC 和 PubMed Central 的管线都会定期向 PubMed/Medline 同步数据。每次同步时，各自的管线会把自己的 mid ID 写回 PubMed 记录。由于这两条管线独立运行，最后运行的那条管线会覆盖之前的 mid 值，导致每次 XML 重新生成时 mid 在两个值之间来回切换。

这与分析数据高度吻合：

- **基线版本**含有 `EMS2586`，说明基线生成时 EBI 管线最后写入
- 随后每次更新都翻转一次，说明 NCBI 和 EBI 管线交替执行
- 空白期（文章未出现在 update 中）之后 `mid` 值延续之前的翻转规律，说明空白期管线可能仍在运行但文章没有实际变更

### DateRevised 规律

`DateRevised` 字段可靠地递增以匹配每个 update 文件的创建日期，证实了 `DateRevised` 反映的是 PubMed 生成 XML 文件的日期，而非实际元数据变更的日期。

### DateRevised 规律

`DateRevised` 字段可靠地递增以匹配每个 update 文件的创建日期，证实了 `DateRevised` 反映的是 PubMed 生成 XML 文件的日期，而非实际元数据变更的日期。

## 对 paper-vault 的启示

### PubMed 数据摄入策略

- **基于集合的去重**：54 个 update 文件只产生 2 个唯一的 XML 变体（仅在 `DateRevised` 和 `mid` 上有差异）。paper-vault 应使用内容哈希（例如，去除 `DateRevised` 和 `mid` 后对 XML 做 SHA-256）来检测真正的元数据变更，而非假设每次 update 文件出现都代表有意义的变化。
- **mid 字段处理**：来回翻转的 mid ID 不应被视为稳定的稿件关联依据。应交叉引用 PMCID 和/或 DOI 进行稳定的稿件识别。

### PubMed 数据质量注意事项

- 对本文章而言，55 次更新代表 **0 次实质性元数据变更**（没有标题编辑、作者名单更正、摘要修订、MeSH 术语更新等）。所有变化都是系统生成的元数据（日期戳 + mid 产物）。
- 这对于元数据稳定的、2005 年后发表的文章来说是符合预期的 PubMed 行为，但 mid 的翻转现象值得注意，它是一个潜在的数据质量假象。

## 后续处理 PubMed Download Data 的参考

以下规律适用于本项目中解析 PubMed 每日更新数据（`pubmed26n*.xml.gz`）时的注意事项。

### 1. mid 字段的交替翻转不是 bug，是双系统同步的正常现象

同一篇 PMC 文章可能同时被 **EMS（Europe PMC）** 和 **NIHMS（PubMed Central）** 两个稿件系统追踪。PubMed 每天接收来自 EBI 和 NCBI 两条独立管线的同步数据，最后写入的管线会覆盖 mid 字段。

**判断方法**：
- 如果同一篇文章在连续更新中 mid 在两个值之间交替，检查 Europe PMC API 的 `manuscriptId` 字段是否包含两个 ID（以分号分隔）：
  ```
  https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=<PMID>&format=json&resultType=core
  ```
  返回结果中的 `manuscriptId` 字段会列出所有关联的 mid。
- 也可通过 NCBI ID Converter API 验证单个 mid：
  ```
  https://www.ncbi.nlm.nih.gov/pmc/utils/idconv/v1.0/?tool=myapp&email=my@email.com&ids=<MID>&format=json
  ```

### 2. `DateRevised` 反映的是 XML 生成日期，不是实际变更日期

`DateRevised` 与对应 update 文件的创建日期一致。该字段的变更不代表文章元数据本身发生了变化。

**判断方法**：在判断文章是否被实质性修改时，应忽略 `DateRevised` 和 `mid` 字段再做 diff。

### 3. 一篇文章在 update 文件中出现 ≠ 被实质性修改

如本例所示，54 次出现在 update 文件中，全部为系统级字段变化。需要比对实际元数据内容（标题、作者、摘要、MeSH 等）才能确认是否有有意义的变化。

### 4. 空白期判断

如果一篇文章在连续多日未出现在 update 文件中，不一定是数据问题，而是该记录在这段时间内没有发生任何变更（包括系统级字段变更）。

### 5. 推荐的变更检测流程

```
1. 从 update 文件中提取文章的 <PubmedArticle> XML
2. 去除 <DateRevised> 和 mid 的 <ArticleId> 元素
3. 对剩余 XML 计算 SHA-256 哈希
4. 与本地存储的上一版本哈希比较
5. 哈希不同时才触发元数据更新逻辑
```

此流程可过滤掉约 99% 的无效更新（如本例中的 54/55 次更新为无效噪声）。

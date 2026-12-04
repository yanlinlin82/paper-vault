# Paper Key Conventions

> 冻结日期:2026-08-03。本文档定义 paper key 的唯一规范。
> key 同时作为**目录名**(`papers/<key>/`)、**BibTeX entry key**(`meta.bib` 首行 `@type{<key>, ...}`)与 **SQLite 索引主键**。
> 所有新增、导入、迁移的 key 必须遵循本规则。修改规则前必须先更新本文档并评估存量数据。

## 1. 字符集

- 仅包含**小写字母、数字、下划线**:`[a-z0-9_]`
- 必须**以小写字母开头**(规范化后以数字开头的,前缀 `k_`)
- 总长度 ≤ **100** 字符

## 2. 规范化算法 `normalize_key(text)`

对任意文本依次执行:

1. **NFKD 分解**
2. **去除组合字符**(重音转写:`é→e`、`ü→u`、`ñ→n` 等)
3. **转小写**
4. **非 `[a-z0-9]` 字符 → `_`**(含空格、标点、路径分隔符、CJK 等非拉丁字符)
5. **合并连续 `_`**
6. **去掉首尾 `_`**
7. 超出 100 字符则截断并去掉尾部 `_`

> 注:CJK 等无法以拉丁字母表达的内容在步骤 4 中被转为 `_` 并在步骤 5/6 中消失;
> 组件因此为空时走 §3 的兜底。重音字符经由 NFKD 在步骤 2 还原为拉丁字母,得以保留。

## 3. 构造规则 `build_key(surname, year, title)`

```
姓氏_年份_标题词
```

- **姓氏**:第一作者姓氏(CrossRef `family` 字段 / 作者字符串的末段),逐字符规范化
  - **单字母姓氏处理**:`Family, Given` 格式下若家族名为单个字母(如 `K, Nakai`),
    几乎必然是名姓颠倒的残留(实为 `K. Nakai`),改用 given 名作为姓氏分量;
    无 given 名时保留单字母姓氏
  - 无作者 → `unknown`
- **年份**:规范化
  - 无年份 → `unknown`
- **标题词**:标题中**前 3 个长度 > 3 字符的单词**,逐词规范化后用 `_` 拼接
  - 无符合条件的词 → `paper`
- 最终 key 超过 100 字符时,保留 `姓氏_年份_` 前缀,截断标题词部分

示例:`Rh(III)-Catalyzed Oxidative C-H Activation/Annulation of Salicylaldehydes`
(作者 Li,2023)→ `li_2023_rh_iii_catalyzed_oxidative_activation_annulation`

## 4. 冲突处理

构造/落盘时按**目录存在性**消解:目标 key 已存在则追加 `_1`、`_2`、…(见 `_resolve_unique_key`)。
`_N` 后缀同样符合字符集,可用于后续再消解。

## 5. 信息变更 → 重新构造 key

当论文的作者 / 年份 / 标题等参与构造的信息变更时,应重新构造 key 并同步所有关联,保持
"文件系统与记录一致":

- 目录改名 `papers/<old>/` → `papers/<new>/`
- 重写 `meta.bib` 的 entry key
- 更新 SQLite 索引(`papers.key` + FTS)
- 更新 `labels.json` 的 `paper_labels` 键、`inbox.db` 的 `library_key`

重新构造 key 是**破坏性操作**(可能影响引用、标签、前端状态)。批量/迁移场景必须先备份(参考
`scripts/normalize-paper-keys.py` 的 manifest 回滚机制)并逐项验证。

运行时例外:编辑论文触发的自动重设 key(`PaperRepository.save_fields_auto_key`)不走
manifest 备份,而是靠同一父目录内的原子改名加写失败回滚——`meta.bib` 写不进去时目录名
会改回原 key 并报错,不留下“目录名与 bib key 不一致”的中间态。需要可回滚记录时(全库
改名、脚本批量操作)仍属上文的“必须先备份”。

### 原 key 备份字段

ID key 重建时,原 key 会写入 `meta.bib` 的 `note` 字段(如
`note = {Original key: qp7c6i27}`),用于最坏情况下的恢复。BibTeX 允许任意自定义字段;
本应用将其作为普通字段解析/渲染,编辑表单不会覆盖它。

## 6. 存量数据迁移(2026-08-03 一次性)

- 对 `papers/` 下全部目录做**字符集规范化**(§2),而非按 §3 重建:
  - 大写 → 小写;`-`/`(`/`)`/`.`/空格等 → `_`;数字开头 → `k_` 前缀
  - 结果零冲突,未使用 `_N` 后缀
- **数字开头 ID key 重建**:将 `k_` 前缀的导入 ID key(如 `k_22295vw2`)按 §3
  从各自 meta.bib 元数据重建为可读 key(如 `gelman_2020_neural_networks_learn`),
  共 7362 个,仅 9 个需 `_N` 后缀
- **Zotero ID key 重建**:将 8 位字母数字 ID key(如 `qp7c6i27`,共 23177 个)按 §3
  重建为可读 key,244 个需 `_N` 后缀;原 key 写入 `note` 字段(见 §5)
- **损坏 meta.bib 修复**:7 个含 HTML 残留(截断 `<span style="...`、不成对引号)导致
  `parse_entries` 失败的 bib 已修复(去 HTML 标签、删截断的 `shorttitle`、平衡引号),
  修复后全库可解析,`repo.load()` 不再失败
- 同步更新:目录名、`meta.bib` entry key、`labels.json`、`inbox.db` 的 `library_key`、SQLite 索引
- 工具:`scripts/normalize-paper-keys.py`(字符集规范化)与
  `scripts/rekey-paper-keys.py`(ID key 重建);均支持 `--dry-run`,执行前写入
  manifest 与 `labels.json` 备份,可回滚
- 迁移后全部 31192 个 key 符合 §1 字符集,`ensure_index` 判定无需重建
- `trash/` 目录未参与迁移(恢复时按 §4 重新消解)

## 7. 不可变性

- key 一旦创建即不可变;`meta.bib` 中用户手写/外部导入的 entry key 也按本规范处理
  (导入时先规范化,非法则拒绝该条)
- 需要变更时走 §5 流程

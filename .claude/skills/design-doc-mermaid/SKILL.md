---
name: design-doc-mermaid
description: Draw a diagram in Mermaid once documentation-policy has chosen Mermaid over draw.io for it, picking the type by the shape of the information. Use for "generate mermaid", 「Mermaid で描く」。
---

# Mermaid Architect - Hierarchical Diagram and Documentation Skill

Mermaid diagram and documentation system with specialized guides and code-to-diagram capabilities.

This skill draws diagrams that `docs/policy/documentation-policy.md` (「Mermaid か draw.io かは、読む人と図種で決める」) assigns to Mermaid. It does not decide between Mermaid and draw.io.

## Decision Tree

### Value Gate: reverse-conversion test (run before drawing)

A diagram must let the reader grasp the **structure** (relations, flow, hierarchy, branching) at a glance without reading prose. A diagram that merely re-packages sentences into boxes is noise, not visualization. See `docs/policy/documentation-policy.md` (「図にする前に『逆変換テスト』を通す」).

**Before generating any diagram, ask: "If I convert this diagram back into a bullet list, is any information lost?"**

- **Straight line (A→B→C) with no branch / merge / loop / parallelism**: No value → use a bullet list, not a diagram
- **Nodes convert back to bullets with zero information loss**: No value → use a table or bullet list
- **Just a 1-to-1 enumeration**: No value → use a table

Only draw when the content needs 2D placement — branching, merging, loops, parallelism, many-to-many, hierarchy, or state transitions. Diagram count is never a goal in itself.

### Type Gate: choose by shape, not by wording (run after the value gate)

Once you have decided to draw, **read `references/diagram-type-selection.md` and pick the type from the shape of the information** — not from the words the user used. "Show me the workflow" does not mean `flowchart`: if states change, it is `stateDiagram-v2`; if several actors exchange messages, it is `sequenceDiagram`; if work sits in status lanes, it is `kanban`.

`flowchart` / `graph` is the **last resort**, not the default. It can express almost anything, and that is exactly why it is chosen too often — being able to express something is not the same as being suited to it.

- **Pick from the shape**: Read `references/diagram-type-selection.md` and take the first matching row
- **flowchart needs justification**: Choose it only when every other row fails. Then state in one line why no other type fits
- **Cannot justify it?**: Choose again — the inability to explain means the shape was never checked
- **A matching row is not a licence**: Some types have narrow limits (`architecture-beta` cannot label edges at all). Check the row's conditions before committing

GitHub renders all 26 Mermaid diagram types (verified by rendering probe), so availability is never a reason to fall back to `flowchart`. Expressiveness is a separate question: when the chosen type cannot carry the information, `graph` with a stated reason is the correct answer, not a failure.

## Available Guides and Resources

### Type Selection (read this first)

| Resource | Full Path | What It Provides |
| --- | --- | --- |
| **Type Selection Table** | `references/diagram-type-selection.md` | Shape → diagram type, and how each shape degrades if drawn as a flowchart. **Entry point for every diagram.** |
| **Full Type Catalog** | `references/mermaid-diagram-guide.md` | Syntax and worked examples for all 26 diagram types |

### Deep-Dive Guides (`references/guides/diagrams/`)

These four cover the most common shapes in depth. They are **not** the full set of options — the catalog above is. Do not settle for one of these four just because it loaded first.

| Guide | Full Path | Load When The Shape Is | Examples |
| --- | --- | --- | --- |
| Activity Diagrams | `references/guides/diagrams/activity-diagrams.md` | Workflows, processes, business logic, user flows, decision trees | "Show checkout flow", "Document ETL pipeline", "Create approval workflow" |
| Deployment Diagrams | `references/guides/diagrams/deployment-diagrams.md` | Infrastructure, cloud architecture, K8s, serverless, network topology | "Show AWS architecture", "Document GCP deployment", "Create K8s diagram" |
| Architecture Diagrams | `references/guides/diagrams/architecture-diagrams.md` | System architecture, component design, high-level structure | "Show system components", "Document microservices", "Architecture overview" |
| Sequence Diagrams | `references/guides/diagrams/sequence-diagrams.md` | API interactions, service communication, request/response flows | "Show API call sequence", "Document auth flow", "Service interactions" |

### Code-to-Diagram Guide & Examples

| Resource | Full Path | What It Provides |
| --- | --- | --- |
| **Master Guide** | `references/guides/code-to-diagram/README.md` | Complete workflow for analyzing any codebase and extracting diagrams |
| **Spring Boot** | `examples/spring-boot/README.md` | Controller→Service→Repository architecture, deployment config, sequence from methods, activity from business logic |
| **FastAPI** | `examples/fastapi/README.md` | Python async patterns, Pydantic models, dependency injection, cloud deployment |
| **React** | `examples/react/README.md` | Component hierarchy, state management, data flow, build pipeline |
| **Python ETL** | `examples/python-etl/README.md` | Data pipeline, transformation steps, error handling, scheduling |
| **Node/Express** | `examples/node-webapp/README.md` | Middleware chain, route handlers, async patterns, deployment |
| **Java Web App** | `examples/java-webapp/README.md` | Traditional MVC, servlet containers, WAR deployment |

### Unicode Symbols Guide

**Full Path:** `references/guides/unicode-symbols/guide.md`

**Load when user mentions:** "unicode symbols", "emoji in diagrams", "semantic icons", "add symbols"

**Quick Reference:**

- 📦 Infrastructure: ☁️ 🌐 🔌 📡 🗄️
- ⚙️ Compute: ⚙️ ⚡ 🔄 ♻️ 🚀 💨
- 💾 Data: 💾 📦 📊 📈 🗃️ 🧊
- 📨 Messaging: 📨 📬 📤 📥 🐰 📢
- 🔐 Security: 🔐 🔑 🛡️ 🚪 👤 🎫
- 📝 Monitoring: 📝 📊 🚨 ⚠️ ✅ ❌

### Python Scripts (`scripts/`)

| Script | Use For | Load When |
| --- | --- | --- |
| `extract_mermaid.py` | Extract diagrams from Markdown, validate syntax | "extract diagrams", "validate mermaid", "find all diagrams" |
| `mermaid_to_image.py` | Convert .mmd to PNG/SVG, batch conversion, custom themes | "convert to image", "render diagram", "create PNG" |
| `resilient_diagram.py` | Full workflow: save .mmd, generate image, validate, error recovery | "generate diagram", "create diagram with validation", "resilient diagram" |

## Resilient Workflow

Use this workflow for every diagram.

**Full Guide:** `references/guides/resilient-workflow.md`

### Key Principle

Add a diagram to markdown only after it passes validation, so broken diagrams never reach the documentation.

**Write the diagram in the document body as a ` ```mermaid ` block — never as an image file referenced from the document.** GitHub renders the block directly. The `.mmd` and `.png` files below exist only to check the rendering: put them outside the repository (`<スクラッチパッド>` = the session's scratch folder) and never commit them.

**When you edit an existing Markdown file, validation covers every diagram in that file — not just the one you touched.** An edit can break a block you were not looking at, so the unit of validation must match the unit of change (the file). Examples that are broken on purpose belong in a `text` fence, never a `mermaid` one — otherwise they fail this check and render as errors on GitHub.

### Using the Script (Recommended)

```bash
# Generate with full error recovery
python scripts/resilient_diagram.py \
    --code "flowchart TD; A-->B" \
    --markdown-file design_doc \
    --diagram-num 1 \
    --title "process_flow" \
    --format png \
    --output-dir <スクラッチパッド> \
    --json
```

**Output:** Both `.mmd` and `.png` files in `<スクラッチパッド>` (always pass `--output-dir`; the default `./diagrams` is inside the repository).

### Error Recovery Priority

When validation fails, the workflow automatically:

1. **Check troubleshooting guide** - `references/guides/troubleshooting.md` (29 documented errors)
2. **General search** - `WebSearch` tool as fallback

### Manual Fallback Steps

If the script is unavailable:

1. **Identify diagram type** from first line (flowchart, sequence, etc.)
2. **Load reference guide** from `references/guides/diagrams/`
3. **Save to** `<スクラッチパッド>/<markdown_file>_<num>_<type>_<title>.mmd`
4. **Validate:** `mmdc -i file.mmd -o file.png -b white`（mmdc が無ければ `npx -y @mermaid-js/mermaid-cli` に置き換える）。既存 Markdown を編集した場合は `python scripts/extract_mermaid.py <編集したファイル> --validate` でファイル内の全図をまとめて検証する（失敗があれば非ゼロ終了で報告される）
5. **On error:** Search `references/guides/troubleshooting.md` for matching error
6. **If not found:** Use search tools in priority order above
7. **Check the rendering:** 生成した PNG を Read ツールで開いて目視する（構文が通っても読めない崩れは目で見ないと分からない）
8. **Add to the document:** 同じコードを文書の本文に ` ```mermaid ` ブロックで書く

## Unicode Semantic Symbols

Always use Unicode symbols to enhance diagram clarity.

**For complete symbol reference, load:** `references/guides/unicode-symbols/guide.md`

## High-Contrast Styling

既定の `classDef` は次のとおり。**記法の例なので描画しない**（ノードが1つも無く、図にしても何も見えない）。

```text
classDef primary fill:#90EE90,stroke:#333,stroke-width:2px,color:darkgreen
classDef secondary fill:#87CEEB,stroke:#333,stroke-width:2px,color:darkblue
classDef database fill:#E6E6FA,stroke:#333,stroke-width:2px,color:darkblue
classDef error fill:#FFB6C1,stroke:#DC143C,stroke-width:2px,color:black
```

**Rules:**

- Light background → Dark text color
- Dark background → Light text color
- Always specify `color:` in every `classDef`

## When to Use What

Diagram requests route by **shape**, not by the words above them — always via `references/diagram-type-selection.md`. The rows below are for non-diagram actions and for loading deep-dive material once the type is already chosen.

- **Any diagram at all**: `references/diagram-type-selection.md` **first**, then the guide for the chosen type
- **Chosen type is sequence**: `references/guides/diagrams/sequence-diagrams.md`
- **Chosen type is deployment / infrastructure**: `references/guides/diagrams/deployment-diagrams.md`
- **Chosen type is architecture / components**: `references/guides/diagrams/architecture-diagrams.md`
- **Chosen type is flowchart (after justifying it)**: `references/guides/diagrams/activity-diagrams.md`
- **Chosen type is any other of the 26**: `references/mermaid-diagram-guide.md`
- **"Spring Boot code"**: `examples/spring-boot/` + relevant diagram guides
- **"FastAPI code", "Python API"**: `examples/fastapi/` + relevant diagram guides
- **"React app", "frontend"**: `examples/react/` + architecture guide
- **"ETL", "data pipeline", "Python batch"**: `examples/python-etl/` + activity guide
- **"symbols", "unicode", "emoji"**: `references/guides/unicode-symbols/guide.md`
- **"syntax error", "diagram won't render", "troubleshoot"**: `references/guides/troubleshooting.md`
- **"extract diagrams"**: `scripts/extract_mermaid.py`
- **"convert to image", "PNG", "SVG"**: `scripts/mermaid_to_image.py`
- **"create diagram", "generate diagram", "add diagram to markdown"**: `scripts/resilient_diagram.py` + `references/guides/resilient-workflow.md`

## Best Practices

1. **Single Responsibility**: One diagram = One concept
2. **Template Reuse**: Leverage existing templates and examples
3. **Load On-Demand**: Only read guides needed for the specific request

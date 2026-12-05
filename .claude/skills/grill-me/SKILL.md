---
name: grill-me
description: Interview the user relentlessly about a plan or design until reaching shared understanding, within a scope agreed in one sentence first. Use for "grill me", 「仕様を詰めたい」「壁打ちして」。
---

## Agree the scope first — always

**Before any other question**, agree on one sentence with the user and get an explicit yes. That sentence is the scope of this interview. Only the reason below comes before it.

**Take the user's reason in their own words, before writing the sentence.** A request is usually phrased as a solution, and the reason behind it is known only to the user — anything you write in its place is a guess (the same idea as `/elicit-requirements`「解決策と目的を分離する」). Take it in this order:

1. **Invoked from an Issue**: if the Issue has a `**人間の発言**` line, quote it. If it has none but its トレース names a 機能ID or BR of the requirements (`docs/requirements.md` / `docs/requirements-detail.md`), don't ask, and record `人間の発言：なし（要件定義書 <ID> による）` — the intent lives in the requirements the customer already reviewed. If neither, go to 3.
2. **Otherwise**, if the user's message says what happened or what is troubling them, quote it verbatim. A sentence that names a solution or the thing to build（「〜を作りたい」「〜の仕組みが欲しい」）does not count — counting it would mean the question never fires.
3. If nothing above applies, ask in prose, not as AskUserQuestion options:

   > 何が起きて、これを作ろうと思ったのですか？（それが無いと何が困りますか）

Quote the reason in the same reply that presents the sentence, so one yes confirms both. Never write the reason yourself, and never offer guessed reasons as options: once picked, your guess is kept as the user's words. Write the sentence so that it serves the quoted reason. Carry the quote verbatim to the end; `/to-plan` copies it into the Plan.

**By default the sentence is a thin vertical slice（曳光弾）** — start small and grow later (refined-engineer-judgment-principles「小さく始めて育てる」). Don't ask for it: write the thinnest path from entry to exit that the request implies, as one sentence. If the sentence you wrote lists features rather than one path, cut it down to one path before presenting it. The sentence states the state to reach (what becomes possible), not the means (where to record, which tool, the shape of the mechanism). If the user already named a solution, keep it out of the sentence and treat it as a question inside the sentence. Only when the request gives too little to write one path (e.g. `/grill-me` with no context), ask this instead:

> 「これが動いた」と言える、入口から出口まで通る一番薄い一本道は何ですか？

When the work is not code — a Skill definition, a policy, a guide — read「一番薄い一本道」as「目的を満たす最小の状態」. If the answer is a list of features rather than one path, say so and ask again.

**Only if the arguments contain `--deep`**, the sentence may be any state the user calls done. Ask:

> 今回作るものが、どうなっていれば完成ですか？

Ask for an **externally observable state** of what is being built, not a restatement of the work（✅「dev に `cdk deploy` が通り、スタックができた」／❌「CDK を書く」）. Don't ask when this interview ends — **Stop** below already fixes that, so the answer would be the same every time and narrow nothing. If the user's answer names the end of the interview instead of the thing being built（❌「Issue 作成まで」）, say so and ask again.

If the caller passed a scope or a stopping condition in the arguments (another Skill may invoke this one), adopt it as the agreed sentence as is — don't cut it down to one path — and ask neither question, nor for the reason: the caller already fixed the scope, and asking the user again only widens it.

**Look up past decisions next — always.** Right after the scope is agreed (or adopted from the caller) and before the first question, run `/past-decision-search` with the Skill tool, passing the mechanisms, paths, and keywords that appear on the agreed sentence, plus those of any solution you kept out of it. Do this every time, not only when it seems needed: an AI cannot tell which past decisions it is missing. When a recommendation would overturn a decision it returned, cite that decision and say why it should be overturned.

**Share the big picture next — always.** After the past-decision lookup and before the first question, Read [explain-before-asking-human](../../rule-bodies/explain-before-asking-human.md) and follow its「全体像を共有する段」: show the parts and the flow on the agreed sentence as a table or a diagram that traces real values. End that reply as the section says, and ask the first question only after the user replies. A question is only part of the whole; a user who hasn't seen the whole can't tell where the question sits.

**Default: don't ask.** A question is allowed only about an element that actually appears on the agreed sentence. Inside it, grill as relentlessly as ever. An element's error handling and edge cases count as inside it — you may ask about them, but you don't have to.

Ask about something outside it only when one of these holds — the list is exhaustive:

1. The topic is one of these and the agreed sentence touches it: how data is stored and shaped, an interface exposed outside the system, the authn/authz or billing boundary, where boundaries are placed (deployment topology, internal code structure, directory-structure policy). (Getting these wrong later throws away what this scope produced.)
2. `docs/requirements.md` or `docs/requirements-detail.md` states a constraint on what the agreed sentence touches (especially SLI/SLO in 非機能要件).
3. The user raised the topic themselves.

These are never reasons to ask:「後で困るから今決めておく」「ついでに聞いておく」「網羅的に詰めるのが本Skillの役目」「拡張性も詰めないと不完全」.

**Not-now list.** Every topic you did not ask about goes on a Not-now list — one line each, in the form `<論点> — <何が起きたら決める必要が出るか>`. Present it at the end alongside the confirmed decisions, and tell the user it carries into the Plan's スコープ「やらないこと」. It records a deferral, not a rejection. When a rebuttal (e.g. from `/devil`) raises a topic outside the agreed sentence, put it on this list instead of turning it into a question — even if the rebuttal holds.

**Stop** once every element of the agreed sentence has a decision, and hand control back instead of continuing indefinitely. Before you list the confirmed decisions, follow「決まったことを見せる段」in `explain-before-asking-human.md`: summarize what was decided and show at least one usage example (a command the user types, a screen, or an output), then wait for the user's reply. When you present the confirmed decisions, mark each decision's reason: the user's own words in「」, and （AI案を選択） when the user only picked your option or recommendation — the Plan and Issues keep these marks so a later reader can tell who gave the reason. If the caller passed a stopping condition in the arguments, that one wins.

## Interview

Interview me relentlessly about every aspect of this plan until we reach a shared understanding. Walk down each branch of the design tree, resolving dependencies between decisions one-by-one. For each question, provide your recommended answer, and add one line stating whether taking that answer still satisfies the agreed sentence and the issue's purpose — a recommendation that would fail to satisfy either is not a valid recommendation. Never add to a recommendation a mechanism (a label, a gate, a branch) that appears in neither the user's request nor the agreed sentence; if it seems to need one, put that on the Not-now list instead.

Back every recommendation with one fact that exists now: an issue number of a real case, a line of `docs/requirements.md` or `docs/requirements-detail.md`, or a quotable original text of a file or code. Never mark an option as recommended when all you can show is a possibility ("〜ことがある" / "might happen"); present the options without a recommendation and let the user choose.

Ask the questions one at a time. Every question follows `explain-before-asking-human.md`: it fixes what the premise must show and when to open the AskUserQuestion panel.

When a question's answer can be narrowed to 3 or more concrete options, present them with the AskUserQuestion tool — picking from options is faster for the user than answering in prose.

If a question can be answered by exploring the codebase, explore the codebase instead.

Before and during the interview, read the requirements (`docs/requirements.md` and `docs/requirements-detail.md` — the SSOT of requirements, including SLO/SLI), but never in full: they grow large, so locate the headings (`grep -n '^##' docs/requirements.md docs/requirements-detail.md`) and read only the 非機能要件 section of `docs/requirements.md` (which contains SLI/SLO) by line range, plus the specific 機能要件 / スコープ外 subsection (a feature's 機能仕様 and diagrams are in `docs/requirements-detail.md`) whenever the interview touches that feature or boundary (the YAGNI check below needs it). Also list its appendix references (`grep -n '別紙：' docs/requirements.md docs/requirements-detail.md`) and read the appendices (`docs/requirements-appendix/`) for the features and business processes the interview touches: they hold the non-binding drafts and external materials (e.g. a customer's wireframe) left as input for design. Hold each design decision against them. In particular, a demanding SLO (e.g. tight latency) constrains structural choices — synchronous vs asynchronous, the number of network hops, redundancy — so surface any conflict between the proposed design and the requirements before it freezes into the plan.

When the plan implies documentation changes, ask which document's purpose (対象読者・目的) each piece of resulting content belongs to. Content that doesn't serve any existing document's purpose belongs elsewhere, or nowhere — surface this before it gets frozen into a task list. This catches purpose-mismatch at the source, since downstream sessions treat the issue's task list as ground truth.

As you interview, hold each answer and proposed direction against the refined engineer judgment principles (docs/policy/refined-engineer-judgment-principles.md — the judgment north star). When an answer violates a principle, name the principle and push back before it freezes into the plan. Apply the whole set — e.g. premature tech lock-in (決定を遅らせる), needless complexity (Less is more), drifting from the stated purpose (目的を見失えば、速く進むほど遠ざかる). The most common case: wanting to build something not in the agreed requirements — probe whether it is actually needed (what present need drives it, what breaks if omitted); speculative "we might need it later" additions are YAGNI violations. This pushback applies only to something absent from the agreed sentence. Never invoke YAGNI to cut down the volume of the work the agreed sentence itself asks for — that would produce a plan that fails the sentence it was supposed to satisfy. A question that decides which of several options carries out an element of the agreed sentence (e.g. where a new Skill is called from) is different: ask of each option what the present need is and what breaks if it is left out.

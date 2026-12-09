# Model routing and approved models

Two controls decide which AI model sees a prompt. Both are enforced in the API, never in the browser.

## 1. Approved models per project (privacy)

Each project has an **approved models** list (project page → *Approved AI models*).

- **Empty (default):** no restriction. Any model the person's role allows can be used.
- **Ticked models:** only those models can be used for that project's chats, documents (retrieval text is part of the prompt) and images (generation, editing, review). Everything else is refused or skipped.
- **Who can change it:** only people with `projects.manage` (Super Admin by default). A project admin cannot, because widening the list sends project data to other providers. Changes are audited (field name only).
- **How it combines with other rules:** a model must pass *every* check: enabled, capability, role (`allowedRoles`) and the project list.
- **If the list leaves nothing usable** (a model was disabled, or the person's role cannot use it) the request fails with "None of the models approved for this project are available to you". It never falls back to an unapproved model.
- **Existing conversations:** if a conversation chose a model that is later un-approved, the next message uses an approved one instead.
- **Chats outside any project** are not affected.

Use it to keep confidential client work on providers whose data terms you trust (for example Bedrock or Vertex inside your own cloud account), and let non-sensitive projects use cheaper models.

## 2. Rule-based routing (cost and fit)

Applies only when nobody picked a model (conversation model empty, and the agent has no model). A model the user or the agent picked always wins when it is allowed.

Each model has a **tier** (Admin → Models → *Pricing, routing and access*): Light, Standard (default) or Advanced. For each message:

| Message | Wants |
|---|---|
| up to 200 characters and no project documents found | Light |
| over 1500 characters | Advanced |
| anything else | Standard |

The server takes the first allowed model of the wanted tier (the chat default first), else the Standard one, else the default. **No model reads the message to decide**, so nothing leaves the server for routing. If no model has a tier, every message goes to the default exactly as before.

Each answer records why (`route_reason`) and the chat shows it under the answer, for example "acme/fast · short question, fast model". Tune the thresholds in `apps/api/src/ai/routing.ts` (they are two constants with tests).

## Not built (ideas, in order)

1. A small router *model* that reads the request. It would itself see the raw prompt, so it must be a model approved for all data, and its output must still pass through the two controls above (it may only suggest).
2. Redacting obvious personal data before a prompt leaves the server.
3. A per-department or per-user default model.

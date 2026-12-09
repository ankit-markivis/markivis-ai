# Amazon Bedrock and Google Vertex AI

Two providers for company data: requests go to your own cloud account under your cloud agreement, not to a model vendor's public API. Both are chat, streaming, tools and vision. Neither has embeddings or images here yet (use another provider for those).

**Status:** the adapters are tested against local fake servers (real AWS SDK requests, both auth styles). They have **not been run against real Bedrock or Vertex yet**: do the check at the end of this page with your first key. Console menus change; if a step below does not match your screen, follow the provider's current documentation.

## Rules that apply to both

- Keys live only in the git-ignored root `.env`. The Vertex JSON file lives **outside the repository** (for example `C:\secrets\`, or `/etc/markai/` on the VPS, readable only by the service user).
- Only explicit credentials connect a provider. Credentials that happen to exist on the machine (AWS profile, `GOOGLE_APPLICATION_CREDENTIALS`) are ignored on purpose.
- A rejected credential shows users only "<provider> rejected the server's credentials". The provider's own message is never shown.
- Use a **dedicated** key per environment (dev, production) with the smallest permissions below. Rotate by creating a new key, updating `.env`, restarting the API, then deleting the old key.
- The Models page shows a provider as connected when credentials are set. It does not prove they work: use **Test** on a registered model.

## Amazon Bedrock

1. In the AWS console choose a region that has the models you want and check each model is available to your account (Bedrock → Model catalog / Model access). Some vendors need a one-time use-case form.
2. Create credentials. Either:
   - **Bedrock API key** (simplest): Bedrock → API keys. Prefer a key tied to an IAM user whose policy is limited as below. Set `BEDROCK_API_KEY`.
   - **IAM access key pair**: an IAM user with the policy below and one access key. Set `BEDROCK_ACCESS_KEY_ID` and `BEDROCK_SECRET_ACCESS_KEY`.
3. Minimal permissions (Converse and ConverseStream are authorised by these two actions). Scope `Resource` to the models and inference profiles you use:
   ```json
   { "Version": "2012-10-17", "Statement": [{ "Effect": "Allow",
     "Action": ["bedrock:InvokeModel", "bedrock:InvokeModelWithResponseStream"],
     "Resource": ["arn:aws:bedrock:*::foundation-model/*", "arn:aws:bedrock:*:<account-id>:inference-profile/*"] }] }
   ```
4. `.env`:
   ```
   BEDROCK_REGION=us-east-1
   BEDROCK_API_KEY=...
   ```
5. Register models in **Admin → Models**: provider *Amazon Bedrock*, model id exactly as Bedrock shows it, set capabilities (CHAT, TOOLS, VISION as the model supports) and prices from the AWS pricing page. Many newer models must be called through a **cross-region inference profile id** (for example an id beginning `us.` or `eu.`) instead of the bare model id: copy the id from the console.

Notes: output is capped at 4096 tokens per answer (fits every common Bedrock model). `BEDROCK_ENDPOINT` is only for a VPC endpoint or a gateway. `BEDROCK_SESSION_TOKEN` is for temporary credentials.

## Google Vertex AI (Gemini)

1. In Google Cloud, pick or create a project and enable the **Vertex AI API**. Billing must be on.
2. Create a **service account** and grant it only the **Vertex AI User** role (`roles/aiplatform.user`).
3. Create a JSON key for it and save it outside the repository. If your organisation blocks key creation, ask an admin to allow it for this one account.
4. `.env`:
   ```
   VERTEX_PROJECT_ID=my-project-id
   VERTEX_LOCATION=us-central1
   VERTEX_CREDENTIALS_FILE=C:\secrets\vertex-sa.json
   ```
   Use `VERTEX_LOCATION=global` for models only served globally. Both the project id and the file path are required together.
5. Register models in **Admin → Models**: provider *Google Vertex AI*, model id with the publisher prefix, for example `google/gemini-2.5-flash`. Check the exact id and region availability in the Vertex model garden. Prices from the Google Cloud pricing page.

Notes: Gemini only, through Vertex's OpenAI-compatible endpoint. Claude on Vertex would need a separate adapter (use Anthropic directly or Bedrock for Claude). Access tokens are minted from the file and refreshed automatically.

## First real check (do this once per provider)

1. Set the keys, restart the API, open **Admin → Models**: the provider should show as connected.
2. Register one cheap model and press **Test**.
3. Chat with it: confirm a streamed answer, then open **Admin → Usage** and confirm tokens and an estimated cost were recorded.
4. If a tool-using agent will use it, run one agent with a tool.
5. Report any failure to the developer with the HTTP status and the provider name from the error. Never paste keys or the JSON file.

## Data handling

Both services are covered by your cloud account's data terms: confirm in AWS and Google's current terms that prompts are not used to train models and how long (if at all) they are logged, and set the account's logging options to match your policy. Markivis AI itself stores prompts only in your database. To keep confidential projects on providers you trust, open the project and use **Approved AI models** (organization project managers only): the API then refuses every other model for that project's chats, documents and images. See `docs/operations/model-routing.md`.

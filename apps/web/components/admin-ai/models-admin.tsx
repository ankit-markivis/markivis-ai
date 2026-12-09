'use client';

import { MODEL_CAPABILITIES, MODEL_TIERS, PROVIDER_LABEL, ROLE_KEYS, TIER_LABEL, type AiModelView, type ModelTier, type ModelPriceView, type RoleKey, type ModelCapability, type ModelProvider, type ProviderStatus } from '@companyai/shared';
import { Plus, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api } from '@/lib/api';
import { Button } from '../ui/button';
import { Alert, Field, Select } from '../ui/field';
import { ROLE_LABEL, Tag } from '../projects/labels';

const CAP_LABEL: Record<ModelCapability, string> = { CHAT: 'Chat', TOOLS: 'Tool calling', VISION: 'Vision', IMAGE: 'Image generation', EMBEDDING: 'Embeddings (document search)' };

export function ModelsAdmin() {
  const [models, setModels] = useState<AiModelView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [providers, setProviders] = useState<ProviderStatus[]>([]);
  const [provider, setProvider] = useState<ModelProvider>('huggingface');
  const chosen = providers.find((p) => p.id === provider);

  const load = useCallback(() => api.models().then(setModels, (e: Error) => setError(e.message)), []);
  useEffect(() => {
    void load();
    api.modelProviders().then(setProviders, () => undefined);
  }, [load]);

  async function run(action: () => Promise<unknown>, success?: string) {
    setError(null);
    setNotice(null);
    try {
      await action();
      if (success) setNotice(success);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  function add(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const capabilities = MODEL_CAPABILITIES.filter((c) => f.get(`cap-${c}`));
    void run(async () => {
      await api.createModel({ provider, modelId: String(f.get('modelId')), label: String(f.get('label')), capabilities });
      setAdding(false);
    });
  }

  return (
    <div className="space-y-4 px-6 py-6 md:px-8">
      {!adding && (
        <Button onClick={() => setAdding(true)}>
          <Plus aria-hidden /> Add model
        </Button>
      )}
      {error && <Alert>{error}</Alert>}
      {notice && <Alert tone="success">{notice}</Alert>}
      {adding && (
        <form onSubmit={add} aria-label="Add model" className="grid max-w-xl gap-3 rounded-xl border border-line bg-surface p-4">
          <label className="grid gap-1.5 text-[13px] font-medium">
            Provider
            <Select name="provider" value={provider} onChange={(e) => setProvider(e.target.value as ModelProvider)}>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                  {p.configured ? '' : ' (not connected)'}
                </option>
              ))}
            </Select>
          </label>
          {chosen && !chosen.configured && <Alert>{chosen.label} has no credentials on the server yet. You can add the model now; calls fail until an operator sets them.</Alert>}
          {provider === 'huggingface' ? (
            <Field key="hf" name="modelId" label="Hugging Face model id" required placeholder="org/model or org/model:provider" hint="Exactly as listed on the model's Inference Providers page." />
          ) : (
            <Field key="other" name="modelId" label="Model id" required placeholder="e.g. gpt-4.1, claude-opus-5-5, gemini-2.5-pro" hint="The provider's own model id. The app never switches models silently." />
          )}
          <Field name="label" label="Display name" required maxLength={80} />
          <fieldset className="grid gap-1.5">
            <legend className="mb-1 text-[13px] font-medium">Capabilities</legend>
            {MODEL_CAPABILITIES.filter((c) => !chosen || chosen.capabilities.includes(c)).map((c) => (
              <label key={c} className="flex items-center gap-2 text-[13px]">
                <input type="checkbox" name={`cap-${c}`} defaultChecked={c === 'CHAT'} className="accent-[var(--color-accent)]" /> {CAP_LABEL[c]}
              </label>
            ))}
          </fieldset>
          <div className="flex gap-2">
            <Button type="submit">Add model</Button>
            <Button variant="outline" onClick={() => setAdding(false)}>Cancel</Button>
          </div>
        </form>
      )}
      {models?.length === 0 && !adding && <p className="text-[13px] text-muted">No models yet. Add one that supports tool calling, then make it the Admin AI model.</p>}
      <ul className="grid gap-3" aria-label="Models">
        {models?.map((m) => (
          <li key={m.id} className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface p-4">
            <div className="min-w-0 flex-1">
              <p className="font-semibold">
                {m.label} {m.isAdminAi && <span className="ml-1 rounded-md bg-accent/10 px-1.5 py-0.5 text-[11px] font-medium text-accent">Admin AI</span>}
                {m.isChatDefault && <span className="ml-1 rounded-md bg-accent/10 px-1.5 py-0.5 text-[11px] font-medium text-accent">Chat default</span>}
                {!m.enabled && <span className="ml-1 text-xs font-normal text-muted">(disabled)</span>}
              </p>
              <p className="truncate font-mono text-xs text-muted">
                {PROVIDER_LABEL[m.provider as ModelProvider] ?? m.provider} · {m.modelId}
              </p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {m.capabilities.map((c) => (
                  <Tag key={c}>{CAP_LABEL[c]}</Tag>
                ))}
              </div>
              <ModelSettings m={m} onSaved={load} />
            </div>
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => run(async () => setNotice(`Model replied: “${(await api.testModel(m.id)).reply}”`))}>Test</Button>
              {!m.isAdminAi && m.enabled && m.capabilities.includes('TOOLS') && (
                <Button variant="outline" size="sm" onClick={() => run(() => api.updateModel(m.id, { isAdminAi: true }))}>Use for Admin AI</Button>
              )}
              {!m.isChatDefault && m.enabled && m.capabilities.includes('CHAT') && (
                <Button variant="outline" size="sm" onClick={() => run(() => api.updateModel(m.id, { isChatDefault: true }))}>Default for chat</Button>
              )}
              <Button variant="outline" size="sm" onClick={() => run(() => api.updateModel(m.id, { enabled: !m.enabled, ...(m.enabled ? { isAdminAi: false, isChatDefault: false } : {}) }))}>
                {m.enabled ? 'Disable' : 'Enable'}
              </Button>
              <Button variant="ghost" size="icon" aria-label={`Delete ${m.label}`} onClick={() => run(() => api.deleteModel(m.id))}>
                <Trash2 aria-hidden />
              </Button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Price history (each change is a new effective-dated row) and which roles may use the model. */
function ModelSettings({ m, onSaved }: { m: AiModelView; onSaved: () => unknown }) {
  const [prices, setPrices] = useState<ModelPriceView[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [roles, setRoles] = useState<RoleKey[]>(m.allowedRoles);
  const [tier, setTier] = useState<ModelTier>(m.tier);
  const load = () => api.prices(m.id).then(setPrices, (e: Error) => setError(e.message));

  async function save(action: () => Promise<unknown>) {
    setError(null);
    try {
      await action();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  return (
    <details className="mt-3 text-[13px]" onToggle={(e) => (e.currentTarget.open && !prices ? void load() : undefined)}>
      <summary className="cursor-pointer text-xs font-medium text-muted hover:text-fg">Pricing, routing and access</summary>
      <div className="mt-3 grid gap-4">
        {error && <Alert>{error}</Alert>}
        {m.capabilities.includes('CHAT') && (
          <fieldset className="grid gap-1.5">
            <legend className="mb-1 font-medium">Automatic routing</legend>
            <p className="text-xs text-muted">
              When someone does not pick a model, short questions go to a Light model and very long ones to an Advanced model; everything else uses the default. Nothing reads the message to decide. If no model has a tier, the default is always used.
            </p>
            <div className="flex items-center gap-2">
              <Select aria-label="Routing tier" value={tier} onChange={(e) => setTier(e.target.value as ModelTier)}>
                {MODEL_TIERS.map((t) => (
                  <option key={t} value={t}>{TIER_LABEL[t]}</option>
                ))}
              </Select>
              <Button size="sm" variant="outline" disabled={tier === m.tier} onClick={() => save(async () => (await api.updateModel(m.id, { tier }), await onSaved()))}>
                Save tier
              </Button>
            </div>
          </fieldset>
        )}
        <fieldset className="grid gap-1.5">
          <legend className="mb-1 font-medium">Who may use it</legend>
          <p className="text-xs text-muted">Nobody ticked means every role.</p>
          <div className="flex flex-wrap gap-3">
            {ROLE_KEYS.map((r) => (
              <label key={r} className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={roles.includes(r)}
                  onChange={(e) => setRoles(e.target.checked ? [...roles, r] : roles.filter((x) => x !== r))}
                  className="accent-[var(--color-accent)]"
                />
                {ROLE_LABEL[r]}
              </label>
            ))}
          </div>
          <div>
            <Button size="sm" variant="outline" onClick={() => save(async () => (await api.updateModel(m.id, { allowedRoles: roles }), await onSaved()))}>
              Save access
            </Button>
          </div>
        </fieldset>
        <div className="grid gap-2">
          <h4 className="font-medium">Prices (used for estimated costs)</h4>
          {prices?.length === 0 && <p className="text-xs text-muted">No price yet. Calls are counted, but their cost shows as unknown.</p>}
          {!!prices?.length && (
            <table className="w-full text-left text-xs">
              <thead className="text-muted">
                <tr>
                  <th className="py-1 font-medium">From</th>
                  <th className="font-medium">Input / 1M tokens</th>
                  <th className="font-medium">Output / 1M tokens</th>
                  <th className="font-medium">Per image</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {prices.map((p) => (
                  <tr key={p.id} className="border-t border-line">
                    <td className="py-1">{new Date(p.effectiveFrom).toLocaleString()}</td>
                    <td>{p.inputPerMillion} {p.currency}</td>
                    <td>{p.outputPerMillion} {p.currency}</td>
                    <td>{p.perImage} {p.currency}</td>
                    <td>{p.active && <span className="text-accent">current</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <form
            aria-label={`New price for ${m.label}`}
            className="flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              const num = (k: string) => Number(f.get(k) || 0);
              const from = String(f.get("effectiveFrom") || "");
              void save(async () =>
                setPrices(
                  await api.addPrice(m.id, {
                    inputPerMillion: num("inputPerMillion"),
                    outputPerMillion: num("outputPerMillion"),
                    perImage: num("perImage"),
                    currency: String(f.get("currency") || "USD"),
                    ...(from ? { effectiveFrom: new Date(from).toISOString() } : {}),
                  }),
                ),
              );
            }}
          >
            <Field name="inputPerMillion" label="Input / 1M" type="number" min={0} step="any" className="w-28" />
            <Field name="outputPerMillion" label="Output / 1M" type="number" min={0} step="any" className="w-28" />
            <Field name="perImage" label="Per image" type="number" min={0} step="any" className="w-24" />
            <Field name="currency" label="Currency" defaultValue="USD" maxLength={3} className="w-20" />
            <Field name="effectiveFrom" label="From (empty = now)" type="datetime-local" />
            <Button type="submit" size="sm">Add price</Button>
          </form>
          <p className="text-xs text-muted">Old prices are kept, so past costs do not change.</p>
        </div>
      </div>
    </details>
  );
}

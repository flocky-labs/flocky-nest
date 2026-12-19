import { useState, type FormEvent } from 'react';
import type { ConnectRequest, ProviderInfo, PublicConfig } from '../../shared/types.js';

interface Props {
  config: PublicConfig;
  providers: ProviderInfo[];
  busy: boolean;
  onSubmit: (request: ConnectRequest) => void;
}

const inputClass =
  'w-full border-b-2 border-ink/20 bg-transparent pt-1 pb-2 text-[17px] text-ink placeholder:text-ink/35 transition-colors focus:border-moss focus:outline-none';
const labelClass = 'mb-1.5 block text-sm font-medium text-ink-soft';

export function ConnectForm({ config, providers, busy, onSubmit }: Props) {
  const [hubUrl, setHubUrl] = useState(config.hubUrl);
  const [name, setName] = useState(config.name);
  const [token, setToken] = useState('');
  const [slots, setSlots] = useState(String(config.slots));
  const [enabled, setEnabled] = useState<string[]>(
    config.enabledProviders.length > 0 ? config.enabledProviders : ['mock.echo'],
  );

  const implemented = providers.filter((provider) => provider.implemented);

  const toggle = (id: string) => {
    setEnabled((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const parsedSlots = Math.min(8, Math.max(1, Number.parseInt(slots, 10) || 1));
    onSubmit({
      hubUrl: hubUrl.trim(),
      name: name.trim(),
      slots: parsedSlots,
      enabledProviders: enabled,
      token: token.trim() || undefined,
    });
  };

  return (
    <section aria-labelledby="connect-heading">
      <h2 id="connect-heading" className="font-display text-2xl">
        Kết nối tới flocky-hub
      </h2>
      <p className="mt-2 max-w-[58ch] text-sm leading-relaxed text-ink-soft">
        Nesty mở một kết nối WSS outbound từ máy này tới hub, không cần mở cổng hay IP công khai.
        Token và cấu hình được giữ trên máy.
      </p>

      <form onSubmit={handleSubmit} className="mt-7 grid gap-x-8 gap-y-6 sm:grid-cols-2">
        <div className="sm:col-span-2">
          <label htmlFor="hubUrl" className={labelClass}>
            Địa chỉ WSS của hub
          </label>
          <input
            id="hubUrl"
            name="hubUrl"
            type="url"
            inputMode="url"
            required
            spellCheck={false}
            placeholder="wss://hub.flock.example/nest/ws"
            value={hubUrl}
            onChange={(event) => setHubUrl(event.target.value)}
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor="nestName" className={labelClass}>
            Tên Nest
          </label>
          <input
            id="nestName"
            name="nestName"
            type="text"
            required
            maxLength={80}
            value={name}
            onChange={(event) => setName(event.target.value)}
            className={inputClass}
          />
        </div>

        <div>
          <label htmlFor="slots" className={labelClass}>
            Số ngăn thực thi song song
          </label>
          <input
            id="slots"
            name="slots"
            type="number"
            min={1}
            max={8}
            required
            value={slots}
            onChange={(event) => setSlots(event.target.value)}
            className={`${inputClass} max-w-28 tabular-nums`}
          />
        </div>

        <div className="sm:col-span-2">
          <label htmlFor="token" className={labelClass}>
            Nest Token
          </label>
          <input
            id="token"
            name="token"
            type="password"
            autoComplete="off"
            spellCheck={false}
            required={!config.hasToken}
            placeholder={config.hasToken ? 'Đã lưu an toàn — bỏ trống để dùng lại token cũ' : 'fkn_…'}
            value={token}
            onChange={(event) => setToken(event.target.value)}
            className={inputClass}
          />
          <p className="mt-2 text-[13px] text-ink-soft">
            {config.hasToken
              ? 'Token được mã hoá bằng keychain của hệ điều hành khi có thể.'
              : 'Token fkn_… do hub cấp riêng cho Nest này.'}
          </p>
        </div>

        <fieldset className="sm:col-span-2">
          <legend className={labelClass}>Năng lực expose</legend>
          <div className="flex flex-wrap gap-2.5">
            {implemented.map((provider) => {
              const checked = enabled.includes(provider.id);
              return (
                <label
                  key={provider.id}
                  className={`inline-flex cursor-pointer items-center gap-2.5 rounded-full border px-4 py-2 text-sm transition-colors has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-moss ${
                    checked ? 'border-moss bg-moss/10 text-ink' : 'border-ink/20 text-ink-soft'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={checked}
                    onChange={() => toggle(provider.id)}
                    className="h-4 w-4 accent-[#245347]"
                  />
                  <span className="font-medium">{provider.label}</span>
                  <span className="text-ink-soft">{provider.id}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        <div className="flex flex-wrap items-center gap-x-5 gap-y-3 sm:col-span-2">
          <button
            type="submit"
            disabled={busy || enabled.length === 0}
            className="rounded-full bg-ink px-7 py-3 text-[15px] font-semibold text-paper transition-colors hover:bg-moss disabled:cursor-progress disabled:opacity-60"
          >
            {busy ? 'Đang kết nối…' : 'Kết nối tới hub'}
          </button>
          {enabled.length === 0 ? (
            <span className="text-sm text-clay">Chọn ít nhất một capability để expose.</span>
          ) : null}
        </div>
      </form>
    </section>
  );
}

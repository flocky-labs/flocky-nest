import { useState, type FormEvent } from 'react';
import type { ProvisionResult } from '@nesty/nest-client';
import type { ConnectRequest, PublicConfig } from '../../shared/types.js';

interface Props {
  config: PublicConfig;
  busy: boolean;
  /** Provision xong → gọi connect với device token fkn_ vừa nhận. */
  onProvisioned: (
    provision: ProvisionResult,
    request: { name: string; hubUrl: string },
  ) => Promise<void> | void;
  /** Người dùng muốn tự nhập token fkn_ → mở ConnectForm nâng cao. */
  onAdvanced: () => void;
}

const inputClass =
  'w-full border-b-2 border-ink/20 bg-transparent pt-1 pb-2 text-[17px] text-ink placeholder:text-ink/35 transition-colors focus:border-moss focus:outline-none';
const labelClass = 'mb-1.5 block text-sm font-medium text-ink-soft';
const stepClass = 'font-display text-[2rem] leading-[0.9] font-medium text-moss';

type Phase = 'form' | 'provisioning' | 'connecting' | 'done';

/**
 * Onboarding 3 bước (#47, NESTY-AC4): nhập API key `fk_` (scope
 * `nest:provision`) → IPC `nesty:provision` đổi sang device token `fkn_`
 * (tự thăng role nesty phía IAM) → kết nối hub luôn với token đó.
 *
 * Token device chỉ đi qua return value của IPC, không log; nếu máy không có
 * keychain, notice fail-closed của main process sẽ hiện sau khi connect —
 * token chỉ giữ trong bộ nhớ, phải provision lại sau khi khởi động lại.
 */
export function Onboarding({ config, busy, onProvisioned, onAdvanced }: Props) {
  const [apiKey, setApiKey] = useState('');
  const [name, setName] = useState(config.name);
  const [hubUrl, setHubUrl] = useState(config.hubUrl);
  const [phase, setPhase] = useState<Phase>('form');
  const [result, setResult] = useState<ProvisionResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const working = phase === 'provisioning' || phase === 'connecting' || busy;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setError(null);
    setPhase('provisioning');
    try {
      const provision = await window.nesty?.provision({
        apiKey: apiKey.trim(),
        name: name.trim(),
        hubUrl: hubUrl.trim(),
      });
      if (!provision) throw new Error('Provision chỉ chạy trong ứng dụng desktop (Electron).');
      setResult(provision);
      setPhase('connecting');
      await onProvisioned(provision, { name: name.trim(), hubUrl: hubUrl.trim() });
      setPhase('done');
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setPhase('form');
    }
  };

  if (phase === 'done') return null;

  return (
    <section aria-labelledby="onboarding-heading">
      <h2 id="onboarding-heading" className="font-display text-2xl">
        Bắt đầu với Nesty
      </h2>
      <p className="mt-2 max-w-[58ch] text-sm leading-relaxed text-ink-soft">
        Ba bước: lấy API key từ web Flocky, để Nesty đăng ký máy này làm một nest, rồi kết nối
        luôn tới hub. Không cần mở cổng hay IP công khai.
      </p>

      <ol className="mt-7 space-y-8">
        <li className="grid grid-cols-[2.2rem_1fr] gap-x-3">
          <span className={stepClass} aria-hidden="true">1</span>
          <div>
            <h3 className="font-semibold text-ink">Nhập API key</h3>
            <p className="mt-1 max-w-[48ch] text-sm leading-relaxed text-ink-soft">
              Tạo key có scope <span className="font-mono text-[13px]">nest:provision</span> trong
              trang console web Flocky (mục API keys). Key bắt đầu bằng{' '}
              <span className="font-mono text-[13px]">fk_</span>.
            </p>
            <form onSubmit={(event) => void handleSubmit(event)} className="mt-4 grid gap-x-8 gap-y-6 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label htmlFor="onb-api-key" className={labelClass}>
                  API key của bạn
                </label>
                <input
                  id="onb-api-key"
                  type="password"
                  autoComplete="off"
                  required
                  value={apiKey}
                  onChange={(event) => setApiKey(event.target.value)}
                  placeholder="fk_…"
                  className={`${inputClass} font-mono`}
                />
              </div>
              <div>
                <label htmlFor="onb-name" className={labelClass}>
                  Tên nest
                </label>
                <input
                  id="onb-name"
                  type="text"
                  required
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  className={inputClass}
                />
              </div>
              <div>
                <label htmlFor="onb-hub-url" className={labelClass}>
                  Địa chỉ hub (WSS)
                </label>
                <input
                  id="onb-hub-url"
                  type="url"
                  required
                  value={hubUrl}
                  onChange={(event) => setHubUrl(event.target.value)}
                  placeholder="wss://nest.flocky.nolanle.dev/nest/ws"
                  className={inputClass}
                />
                <p className="mt-1 text-[12px] text-ink-soft">
                  Mặc định trỏ tới hub chính thức; chỉ đổi khi chạy hub local.
                </p>
              </div>
              <div className="sm:col-span-2">
                {error ? (
                  <p
                    role="alert"
                    className="mb-4 max-w-[52ch] rounded-2xl border border-clay/40 bg-clay/10 px-4 py-3 text-sm text-clay"
                  >
                    {error}
                  </p>
                ) : null}
                <button
                  type="submit"
                  disabled={working}
                  className="rounded-full bg-ink px-6 py-2.5 text-sm font-semibold text-paper transition-colors hover:bg-moss disabled:cursor-progress disabled:opacity-60"
                >
                  {phase === 'provisioning'
                    ? 'Đang đăng ký nest…'
                    : phase === 'connecting'
                      ? 'Đang kết nối hub…'
                      : 'Đăng ký nest và kết nối'}
                </button>
                <p className="mt-3 text-[13px] text-ink-soft">
                  API key chỉ dùng một lần để đổi device token, không được lưu lại.
                </p>
              </div>
            </form>
          </div>
        </li>
        <li className="grid grid-cols-[2.2rem_1fr] gap-x-3">
          <span className={`${stepClass} text-ink/25`} aria-hidden="true">2</span>
          <div>
            <h3 className="font-semibold text-ink/50">Nesty đăng ký máy này</h3>
            <p className="mt-1 max-w-[48ch] text-sm leading-relaxed text-ink-soft/70">
              Manifest phần cứng + danh mục capability đang bật được gửi lên hub; hub trả device
              token{' '}
              <span className="font-mono text-[13px]">fkn_</span>. Nếu máy không có keychain,
              token chỉ nằm trong bộ nhớ — sau khi khởi động lại bạn provision lại (bước 1).
            </p>
          </div>
        </li>
        <li className="grid grid-cols-[2.2rem_1fr] gap-x-3">
          <span className={`${stepClass} text-ink/25`} aria-hidden="true">3</span>
          <div>
            <h3 className="font-semibold text-ink/50">Chạy</h3>
            <p className="mt-1 max-w-[48ch] text-sm leading-relaxed text-ink-soft/70">
              Nesty mở kết nối WSS tới {hubUrl}, nhận offer và chạy task ngay trên máy
              này. Màn hình chính sẽ hiện sân tổ, feed việc và credits.
            </p>
          </div>
        </li>
      </ol>

      <p className="mt-6 text-[13px] text-ink-soft">
        Đã có device token{' '}
        <span className="font-mono text-[13px]">fkn_</span> từ trước?{' '}
        <button
          type="button"
          onClick={onAdvanced}
          className="font-medium text-moss underline-offset-2 hover:underline"
        >
          Kết nối thủ công
        </button>
        {result ? (
          <>
            {' '}
            · nest đã đăng ký: <span className="font-mono text-[13px]">{result.nest_id}</span>
          </>
        ) : null}
      </p>
    </section>
  );
}

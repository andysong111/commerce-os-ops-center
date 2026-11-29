import { useEffect, useState } from "react";
import { currentRestockDraft, restockTemplate } from "@/lib/restockAlertCore";

type Template = { name: string; body: string; version: string };
type Props = { body: string; apply: (body: string) => void };
const field =
  "w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm";

export function RestockTemplatePicker({ body, apply }: Props) {
  const [items, setItems] = useState<Template[]>([]);
  const [name, setName] = useState("");
  const [message, setMessage] = useState("");
  const [available, setAvailable] = useState(false);
  const [revision, refresh] = useState(0);
  const [saving, setSaving] = useState(false);
  const existing = items.find((item) => item.name === name.trim());

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch("/api/restock-alerts?templates", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        const { templates } = await response.json();
        if (!Array.isArray(templates)) throw new Error();
        if (!controller.signal.aborted) {
          setItems(templates);
          setAvailable(true);
        }
      } catch {
        if (!controller.signal.aborted)
          setMessage("템플릿 목록을 불러오지 못했습니다.");
      }
    }
    void load();
    return () => controller.abort();
  }, [revision]);

  async function save() {
    if (!available || saving || !name.trim() || !body.trim()) return;
    setSaving(true);
    try {
      const response = await fetch("/api/restock-alerts", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "save-template",
          name: name.trim(),
          body,
          version: existing?.version ?? null,
        }),
      });
      const result = await response.json();
      if (!response.ok)
        throw new Error(result.error || "템플릿을 저장하지 못했습니다.");
      const item: Template = result.template;
      setItems((previous) =>
        [...previous.filter((t) => t.name !== item.name), item].sort((a, b) =>
          a.name.localeCompare(b.name, "ko"),
        ),
      );
      setMessage("‘" + item.name + "’ 템플릿을 저장했습니다.");
      setName("");
    } catch (e) {
      setMessage(
        e instanceof Error ? e.message : "템플릿을 저장하지 못했습니다.",
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-2">
      <label className="block text-sm font-semibold">
        문자 템플릿 불러오기
        <select
          className={field + " mt-1 font-normal"}
          value=""
          disabled={saving}
          onChange={(e) => {
            const item = items.find((t) => t.version === e.target.value);
            if (!item && e.target.value !== "default") return;
            apply(currentRestockDraft(item?.body ?? restockTemplate));
            setName("");
            setMessage(
              (item?.name ?? "기본 입고알림") + " 문구를 불러왔습니다.",
            );
          }}
        >
          <option value="" disabled>
            템플릿 선택
          </option>
          <option value="default">기본 입고알림</option>
          {items.map((item) => (
            <option key={item.version} value={item.version}>
              {item.name}
            </option>
          ))}
        </select>
      </label>
      <details className="text-sm">
        <summary className="cursor-pointer text-blue-700">
          현재 초안을 템플릿으로 저장
        </summary>
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <label className="min-w-0 flex-1">
            템플릿 이름
            <input
              className={field + " mt-1"}
              value={name}
              placeholder="예: 도매 고객 입고안내"
              maxLength={60}
              disabled={saving}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (!e.nativeEvent.isComposing) void save();
                }
              }}
            />
          </label>
          <button
            type="button"
            disabled={saving || !available || !name.trim() || !body.trim()}
            className="rounded-lg border px-3 py-2 disabled:opacity-50"
            onClick={() => void save()}
          >
            {existing ? "같은 이름의 템플릿 업데이트" : "템플릿 저장"}
          </button>
        </div>
      </details>
      {message && (
        <p role="status" className="text-xs text-slate-700">
          {message}{" "}
          <button
            type="button"
            disabled={saving}
            className="text-blue-700"
            onClick={() => {
              setAvailable(false);
              setMessage("");
              refresh((v) => v + 1);
            }}
          >
            목록 새로고침
          </button>
        </p>
      )}
    </div>
  );
}

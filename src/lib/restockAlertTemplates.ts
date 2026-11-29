import { randomUUID } from "node:crypto";
import { createSupabaseAdminClient } from "./supabase/admin";
import { RestockInputError, restockDraftBody } from "./restockAlertCore";

const table = "restock_message_templates";
export async function readRestockTemplates(owner: string) {
  const db = await createSupabaseAdminClient();
  if (!db) throw new Error("DATABASE");
  const result = await db
    .from(table)
    .select("name,body,version")
    .eq("owner_id", owner)
    .order("name");
  if (result.error) throw new Error("DATABASE");
  return { templates: result.data };
}
export async function saveRestockTemplate(
  owner: string,
  input: Record<string, unknown>,
) {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 60 || /[\r\n\t]/.test(name))
    throw new RestockInputError("템플릿 이름을 1~60자로 입력해 주세요.");
  if (name === "기본 입고알림")
    throw new RestockInputError(
      "기본 문구를 수정해 저장하려면 새 템플릿 이름을 입력해 주세요.",
    );
  if (typeof input.body !== "string")
    throw new RestockInputError("저장할 초안을 입력해 주세요.");
  const body = restockDraftBody(input.body);
  const db = await createSupabaseAdminClient();
  if (!db) throw new Error("DATABASE");
  const version = randomUUID();
  if (
    input.version != null &&
    (typeof input.version !== "string" ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(input.version))
  )
    throw new RestockInputError("템플릿을 다시 불러와 주세요.");
  const write =
    input.version == null
      ? db.from(table).insert({ owner_id: owner, name, body, version })
      : db
          .from(table)
          .update({ body, version })
          .eq("owner_id", owner)
          .eq("name", name)
          .eq("version", input.version);
  const result = await write.select("name,body,version");
  if (result.error && result.error.code !== "23505")
    throw new Error("DATABASE");
  if (!Array.isArray(result.data) || result.data.length !== 1)
    throw new RestockInputError(
      "같은 이름의 템플릿이 저장되거나 변경됐습니다. 목록을 다시 불러와 주세요.",
    );
  return { template: result.data[0] };
}

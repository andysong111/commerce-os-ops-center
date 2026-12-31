// This module is shared with the browser. Never include the signed launch URL or a raw provider error in a diagnostic.
export function canonicalOpsOffer(value: unknown) {
  if (typeof value !== "string") return "";
  try {
    const url = new URL(value);
    return url.origin === "https://detail.1688.com" && !url.username && !url.password && /^\/offer\/\d+\.html$/.test(url.pathname)
      ? url.origin + url.pathname : "";
  } catch { return ""; }
}

const source = "상품출시 진행관리에서 같은 상품의 다른 1688 상세 링크를 지정하고 다시 선택하세요.";
const check = "다시 제작하지 말고 기존 작업 상태와 크레딧 사용 내역을 확인하세요.";
const extension = "이 Chrome에서 AI 사우루스 Importer를 업데이트한 뒤 OPS 탭을 새로고침하세요.";
const unknown = ["원인 미확인", "수집 창과 기존 작업 상태를 확인하세요. 반복되면 상품코드와 문의코드를 알려주세요."];
const confirmSession = "1688 상품 탭에서 Importer의 ‘1688 로그인만 확인’을 누르세요. 확인에 성공하면 ‘해당 상품의 수집 창 확인’ → ‘로그인 후 다시 수집’을 한 번 누르세요.";
// Importer 0.4.69 may supply a more specific reason. Studio can also send just 104.
const sessionReasons: Record<string,string> = {
  P:"상품의 전체 옵션을 보려면 로그인 필요", G:"상품 탭과 구매자센터의 로그인 표시가 다름",
  A:"구매자센터에 로그인 요청이 표시됨", D:"구매자센터 이동 확인 불가",
  L:"구매자센터 메뉴 인식 실패", W:"구매자센터 로딩 지연", N:"확인 중 구매자센터 탭이 변경됨",
  O:"구매자센터 탭 열기 실패", R:"구매자센터 탭 읽기 실패",
  T:"1688 상품 탭 확인 불가", C:"1688 상품 탭과 Importer 연결 확인 필요",
};
const copy:Record<string,string[]> = {
  "AIS-1688-101":["1688 로그인 필요","같은 Chrome의 1688 상품 탭에서 로그인하고 수집 창으로 돌아오세요."],
  "AIS-1688-102":["1688 접근 제한","반복 요청을 멈추고 상품 페이지 접근이 가능한지 확인하세요."],
  "AIS-1688-103":["1688 보안 확인 필요","열린 1688 상품 탭에서 직접 보안 확인을 마쳐 주세요."],
  "AIS-1688-104":["수집 당시 1688 로그인 확인 불가", confirmSession],
  "AIS-1688-201":["상품 정보 확인 불가",source],
  "AIS-1688-202":["수집 이미지 부족","상품 전체가 선명하게 나온 사진이 필요합니다. " + source],
  "AIS-1688-203":["판매 옵션 확인 불가",source],
  "AIS-1688-204":["옵션과 이미지 연결 실패","옵션마다 사진을 구분할 수 있는 링크인지 확인하세요."],
  "AIS-1688-205":["수집 자료 전달 실패","수집 창과 제작 화면의 연결을 확인하세요."],
  "AIS-1688-206":["1688 수집 시간 초과","열린 상품 탭에 로그인 또는 보안 확인 안내가 있는지 확인하세요."],
  "AIS-1688-207":["1688 상품 링크 오류","상품출시 진행관리에서 https://detail.1688.com/offer/숫자.html 형식의 상품 링크를 확인하세요."],
  "AIS-1688-208":["1688 상품 탭 확인 불가","처음 수집을 시작한 Chrome 탭에서 확인하세요."],
  "AIS-1688-301":["Importer 연결 확인 필요",extension],
  "AIS-1688-901":["수집 서비스 오류",check],
  "AIS-1688-899":unknown,
  "AIS-GEN-201":["AI 사우루스 로그인 필요","같은 Chrome에서 AI 사우루스에 로그인하고 기존 작업을 확인하세요."],
  "AIS-GEN-202":["제작 크레딧 부족","잔액과 상품별 제작 비용을 확인하세요."],
  "AIS-GEN-203":["기존 제작 확인 필요",check],
  "AIS-GEN-301":["제작 서비스 혼잡",check],
  "AIS-GEN-302":["제작 응답 지연",check],
  "AIS-GEN-401":["이미지 저장 확인 필요",check],
  "AIS-GEN-503":["제작 서비스 설정 오류","운영 연결 설정을 관리자에게 확인하세요."],
  "AIS-GEN-504":["이미지 생성 오류",check],
  "OPS-LINK-MISSING":["1688 상품 링크 없음","상품출시 진행관리에서 제작용 1688 상품 링크를 등록하고 다시 선택하세요."],
  "OPS-ACCOUNT":["작업 계정 불일치","이 묶음을 처음 만든 OPS 계정으로 열어 주세요."],
  "OPS-SLOW":["수집 응답 대기 중","수집 창에 로그인이나 보안 안내가 있는지 확인하고 기존 작업 상태를 조회하세요."],
  "OPS-LOGIN":["OPS 로그인 만료","OPS에 로그인한 뒤 같은 작업을 열어 주세요."],
  "OPS-CONFIG":["OPS 제작 연결 미설정","운영 연결 설정과 제작 권한을 확인하세요."],
  "OPS-PROVIDER-AUTH":["제작 서비스 인증 거절","OPS와 AI 사우루스의 연결 권한을 확인하세요."],
  "OPS-NETWORK":["제작 서비스 통신 오류","연결을 확인한 뒤 기존 작업 상태부터 확인하세요."],
  "OPS-RELEASE":["운영 버전 확인 불가","제작 엔진과 배포된 확장 버전이 일치하는지 확인하세요."],
  "OPS-VERSION":["Importer 버전 불일치","Chrome 확장 프로그램에서 위에 표시된 필요 버전만 켜고 다른 버전을 끈 뒤 이 탭을 새로고침하세요. 필요 버전이 없을 때만 설치하세요."],
  "OPS-MULTIPLE":["Importer가 두 번 이상 응답함","Chrome 확장 프로그램에서 필요 버전 하나만 켠 뒤 이 탭을 새로고침하세요."],
  "OPS-MISSING":["현재 탭에서 수집 창을 찾지 못함","처음 사용한 OPS 탭을 확인하세요. 창이 닫혔다면 기존 작업 확인 후 같은 수집 창을 여세요."],
  "OPS-EXPIRED":["미과금 수집 만료","실패 목록에서 해당 상품을 다시 준비할 수 있습니다."],
  "OPS-REVIEW":["판매 옵션 검토 필요","선택한 필수 옵션과 판매명을 확인하세요."],
  "OPS-RECEIPT":["제작 내역과 접수 상태 불일치","새 수집 또는 제작을 중단하고 기존 제작 번호와 사용 내역을 확인하세요."],
  "OPS-ENDED":["기존 제작 종료","AI 사우루스 작업 내역에서 실패 또는 취소 사유와 사용 크레딧을 확인하세요."],
  "OPS-PENDING":["제작 접수 확인 중",check],
  "OPS-CHANGED":["작업 정보 변경","작업판을 새로고침하고 상품 정보와 제작 비용을 확인하세요."],
  "OPS-STORAGE":["브라우저 저장소 사용 불가","이 사이트의 저장소를 허용한 뒤 기존 접수 내역부터 확인하세요."],
  "OPS-REPLY":["응답 형식 확인 불가",check],
  "OPS-UNKNOWN":unknown,
};
for (const suffix of [101,102,103,402,501]) copy["AIS-GEN-"+suffix] = ["제작 원본 확인 필요",source];

// Legacy bridges only supplied Korean text. Explicit codes (including unknown ones) always win.
const legacy:[RegExp,string][] = [
  [/OPS에 로그인|OPS 로그인|OPS 인증/, "OPS-LOGIN"],
  [/로그인 상태가 적용|로그인.*확인하지 못/, "AIS-1688-104"],
  [/AI 사우루스.*로그인|SAAS_AUTH_REQUIRED/, "AIS-GEN-201"],
  [/1688 로그인이? 필요|1688.*로그인.*만료|login_required/i,"AIS-1688-101"],
  [/1688.*보안 확인이 필요|captcha_required/i,"AIS-1688-103"],
  [/접근을 제한/,"AIS-1688-102"],
  [/옵션과 상품 이미지|옵션 이미지.*누락|OPTION_IMAGE_VERIFICATION_FAILED/i,"AIS-1688-204"],
  [/판매\s?옵션.*확인하지|structured_options_pending/i,"AIS-1688-203"],
  [/이미지를 충분히 확보하지|이미지(?:가| 수가)? (?:부족|충분하지)|insufficient_images|images_pending/i,"AIS-1688-202"],
  [/제작용 1688 링크|링크 불량|invalid_source_url/i,"AIS-1688-207"],
  [/상품정보를 확인하지 못/,"AIS-1688-201"],
  [/자료를 제작 화면으로 전달/,"AIS-1688-205"],
  [/가져오는 시간이 초과|collector_timeout/i,"AIS-1688-206"],
  [/처음 수집을 시작한 OPS 탭|source_tab_unavailable/i,"AIS-1688-208"],
  [/Importer/i,"AIS-1688-301"],
  [/크레딧.*부족|INSUFFICIENT_CREDITS/i,"AIS-GEN-202"],
  [/AI 사우루스에서 제작이 종료/,"OPS-ENDED"],
  [/제작 요청 시간이 지났습니다. 이 시도에서 사용된 크레딧은 없습니다/,"OPS-EXPIRED"],
  [/이 계정으로 선택한 제작 작업/,"OPS-ACCOUNT"],
  [/단품 판매명|판매 옵션이 변경|옵션 상품의 판매명/,"OPS-REVIEW"],
  [/상품 정보나 수집 방식|크레딧이 바뀌|크레딧이 변경|작업이 변경/,"OPS-CHANGED"],
  [/Failed to fetch|응답이 지연|NetworkError/i,"OPS-NETWORK"],
];
export function saurusIssue(input:unknown) {
  const text = (input instanceof Error ? input.message : typeof input === "string" ? input : "").slice(0,4000).trim();
  const match = text.match(/\b(?:AIS-1688-104-([A-Z])|AIS-(?:1688|GEN)-\d{3}|OPS-[A-Z]+(?:-[A-Z]+)*)\b/i);
  const reason = match?.[1]?.toUpperCase();
  if (reason && Object.hasOwn(sessionReasons, reason)) {
    return {code: "AIS-1688-104-" + reason, title: sessionReasons[reason], action: confirmSession};
  }
  const explicit = reason ? "AIS-1688-104" : match?.[0].toUpperCase();
  const code = explicit ?? legacy.find(([rule])=>rule.test(text))?.[1] ?? "OPS-UNKNOWN";
  const [title,action] = copy[code] ?? unknown;
  return {code:copy[code] || /^AIS-/.test(code) ? code : "OPS-UNKNOWN", title,action};
}

export function linkIssue(sourceUrl:unknown) {
  return canonicalOpsOffer(sourceUrl) ? "" : typeof sourceUrl === "string" && sourceUrl.trim() ? "AIS-1688-207" : "OPS-LINK-MISSING";
}

export function checkImporter(required:string, actual?:string) {
  if (required && actual !== required) throw Error("OPS-VERSION");
}

type CardInput = {job:boolean; pending:boolean; phase:string; issue?:string; sameVersion:boolean};
export function cardDecision({job,pending,phase,issue,sameVersion}:CardInput) {
  if (job) return {mode:"job",advance:true};
  if (pending || phase==="started") return {mode:"pending",advance:phase==="started"};
  if (!sameVersion) return {mode:"update",advance:false};
  if (phase==="review") return {mode:"review",advance:true};
  if (phase==="missing") return {mode:"resume",advance:false};
  // Only a documented product-specific failure can be skipped without risking a cascade of failed logins.
  const local = ["AIS-1688-201","AIS-1688-202","AIS-1688-203","AIS-1688-204","AIS-1688-207"];
  return {mode:"wait",advance:(phase==="failed" || phase==="attention") && local.includes(saurusIssue(issue).code)};
}

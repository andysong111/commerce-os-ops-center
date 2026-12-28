import { DOMEGGOOK_RENEWAL_TITLE } from "../../shared/domeggook-stock-report.mjs";
import { detailPageSaasTest260807Module } from "@/lib/detailPageSaasTest260807Module";
import { detailPageSaasTestModule } from "@/lib/detailPageSaasTestModule";
import { DETAIL_PAGE_V3_BASELINE_NOTE } from "@/lib/detailPageV3ProductionBaseline";
import { extendedModuleRegistry } from "@/lib/extendedModuleRegistry";
import { purchaseCyclePreflightModule } from "@/lib/purchaseCyclePreflightModule";
import { purchaseCycleProgressModule } from "@/lib/purchaseCycleProgressModule";
import { fastPurchaseMvpModule } from "@/lib/fastPurchaseMvpModule";
import { keywordEngineElonLabModule } from "@/lib/keywordEngineElonLabModule";
import { legacySeoBulkCloudModule } from "@/lib/legacySeoBulkCloudModule";
import { reliabilityLearningModule } from "@/lib/reliabilityLearningModule";
import { seoTitleCloudShoplingRunnerModule } from "@/lib/seoTitleCloudShoplingRunnerModule";
import { shoplingSeoDispatchModule } from "@/lib/shoplingSeoDispatchModule";
import type { CommerceModule } from "@/lib/moduleRegistry";

const inventoryStockOperationsModule: CommerceModule = {
  id: "inventory-stock-operations",
  title: "재고·품절·판매재개",
  navigationLabel: "재고·품절·판매재개",
  description:
    "창고에서 품절을 확인한 B코드와 재입고·실사 수량만 입력하면 이후 입고·판매를 반영해 현재 재고와 판매상태를 자동 판단합니다.",
  status: "available",
  route: "/china-order-manager/stock-control",
  category: "발주·입고 관리",
  inputType: "품절 B코드, 재입고·실사 현재수량",
  outputType: "현재 재고, 품절·판매중 자동판단, 반영 대기·확인 필요 상태",
  historySupport: true,
  externalProject: false,
  note: "내부 Shopling 화면번호와 기술 경로는 기본 운영화면에서 숨기고 실제 작업에 필요한 상태와 행동만 표시합니다.",
  helperNote: "B코드 중심 · 자동판단",
  actionLabel: "재고 운영 열기",
  safetyBadge: "실물확인 기준",
};

const warehouseCapacityModule: CommerceModule = {
  id: "warehouse-capacity",
  title: "창고 지도·위치코드 관리",
  navigationLabel: "창고 지도·위치코드 관리",
  description:
    "실제 창고 지도로 1,164개 물리 수납칸의 대·소 바구니, 상품 점유·미확인·빈자리, 판매상태와 실사 진행률을 확인하고 신규 입고 수용량을 관리합니다.",
  status: "available",
  route: "https://storage-organization.vercel.app/warehouse-map/index.html",
  category: "창고 운영",
  inputType: "실제 물리 수납칸, 옵션별 대표 B코드와 점유구간, 대·소 규격, 실사·예약 상태",
  outputType: "창고 지도, 대·소별 수용률, 실사 진행률, 정리 후보, 신규상품 배정 가능 공간",
  historySupport: true,
  externalProject: true,
  note: "Storage Organization의 실제 물리 슬롯 지도를 창고 수용능력의 공식 기준으로 사용합니다. 미확인·점유추정 칸은 실물 확인 전 빈자리로 계산하지 않으며, 실제 위치 이동과 Shopling 쓰기는 canary 검증 전까지 차단합니다.",
  helperNote: "52개 선반 · 1,164칸 · 물리지도 기준",
  actionLabel: "창고 지도 열기",
  safetyBadge: "미실사 공간 자동배정 금지",
};

const domeggookPeriodExtensionModule: CommerceModule = {
  id: "domeggook-period-extension",
  title: DOMEGGOOK_RENEWAL_TITLE,
  navigationLabel: DOMEGGOOK_RENEWAL_TITLE,
  description:
    "기간종료 상품을 무료 연장하고, 판매종료 상품 중 현재수량이 0개인 상품을 9,999개로 갱신한 결과를 확인합니다.",
  status: "available",
  route: "/domeggook-period-extension",
  category: "채널 자동화",
  inputType: "도매꾹 계정별 아이디, 실행시간, 연장기간, 독립 Chrome 로그인 세션",
  outputType: "예약 실행 상태, 대상 상품, 비용 0원 검증, 실행 후 재조회 기록",
  historySupport: true,
  externalProject: false,
  note: "로컬 Windows에서만 실행하며 비밀번호는 현재 Windows 사용자 전용 암호화 저장소에 보관합니다. 비용이 발생하거나 계정·대상·완료 재조회가 일치하지 않으면 중단합니다.",
  helperNote: "다계정 · 독립 로그인 · 로컬 예약",
  actionLabel: "기간연장 및 판매종료 갱신 열기",
  safetyBadge: "0원·계정·재조회 검증",
};

const isolatedBaseModules: readonly CommerceModule[] = extendedModuleRegistry.map(
  (module) => {
    if (module.id === "sourcing-engine") {
      return {
        ...module,
        title: "소싱센터",
        navigationLabel: "소싱센터",
        description:
          "1688 후보 수집부터 한국 수요, 실제 공급상품·SKU, 수익성, 시장가격, AI 상세페이지 사전검사, 소액 테스트 발주까지 전체 소싱 순서를 한 화면에서 확인하고 필요한 단계로 바로 이동합니다.",
        route: "/sourcing-center",
        category: "소싱",
        inputType: "1688 후보, NAVER 수요, 실제 공급상품·SKU, 계획원가, 한국 시장가격, AI 상세페이지 검사결과",
        outputType: "현재 다음 행동, 단계별 통과·탈락 흐름, TEST_READY까지의 전체 소싱 진행상태",
        historySupport: true,
        externalProject: false,
        note: "소싱엔진의 실제 계산·검증 화면은 독립 Production에서 실행하고, OPS Center 소싱센터는 쉬운 용어의 통합 입구와 현재 다음 행동을 제공합니다.",
        helperNote: "전체 소싱 흐름 · 한눈에 보기",
        actionLabel: "소싱센터 열기",
        safetyBadge: "TEST_READY 전 실제 발주 없음",
      };
    }
    if (module.id !== "detail-page-studio") return module;
    return {
      ...module,
      title: "Commerce OS Detail Page Studio · SaaS 전용 · Production",
      navigationLabel: "상세페이지 스튜디오 · SaaS 전용",
      description:
        "외부 고객용 standalone SaaS Production입니다. 입력부만 1688 링크·브라우저 가져오기 또는 이미지 업로드로 분리하고, 상세페이지와 대표·부가 이미지 생성 과정은 상품출시진행관리 OPS source-first-v3 기준을 사용합니다.",
      route: "https://commerce-os-detail-page-saas.vercel.app/",
      inputType:
        "1688 링크·브라우저 가져오기 또는 제품 이미지 3~60장, 실제 판매 옵션, 문구 언어",
      outputType:
        "OPS source-first-v3 상세페이지 1000×14000 JPG, 대표 1장·부가 4장, 사용자 작업 원장과 결과 6개 저장",
      note: `${DETAIL_PAGE_V3_BASELINE_NOTE} 이 카드는 standalone SaaS Production을 엽니다. 내부 상품출시진행관리 연결본과 테스트 Studio 주소는 변경하지 않습니다.`,
      helperNote: "Standalone SaaS Production · OPS V3",
      actionLabel: "SaaS Production 열기",
      safetyBadge: "내부 OPS와 분리",
    };
  },
);

export const opsModuleRegistry: readonly CommerceModule[] = [
  {
    id: "partner-catalog", title: "도매매 상품 찾기",
    description: "모델별 가격과 판매 시기를 비교하고 파트너용 상품번호와 인증서류를 관리합니다.",
    status: "available", route: "/partner-catalog", category: "판매·가격",
    inputType: "모델번호, 상품명, B코드, 시즌, 옵션과 가격대", outputType: "판매 확인 상품번호와 옵션별 가격",
    historySupport: true, externalProject: false, note: null, actionLabel: "상품 찾기",
  },
  {
    id: "bcode-sales-claims", title: "B코드별 매출·클레임",
    description: "상품별 주문매출과 반품·취소·교환 접수 추이를 비교합니다.",
    status: "available", route: "/bcode-sales-claims", category: "판매·가격",
    inputType: "샵플링 주문·클레임, 기준월과 분석 기간", outputType: "B코드별 그래프와 발주 분석용 일별 자료",
    historySupport: true, externalProject: false, note: null, actionLabel: "매출·클레임 분석 열기",
  },
  reliabilityLearningModule,
  domeggookPeriodExtensionModule,
  inventoryStockOperationsModule,
  { id: "restock-alerts", title: "고객 입고알림", description: "B코드와 고객 번호로 입고알림을 신청하고 문자 발송 결과를 확인합니다.",
    status: "available", route: "/restock-alerts", category: "발주·입고 관리", inputType: "B코드·휴대폰·선택 구매처",
    outputType: "입고 후 고객 문자와 발송 결과", historySupport: true, externalProject: false, note: null, actionLabel: "입고알림 신청" },
  warehouseCapacityModule,
  ...isolatedBaseModules,
  legacySeoBulkCloudModule,
  keywordEngineElonLabModule,
  seoTitleCloudShoplingRunnerModule,
  shoplingSeoDispatchModule,
  fastPurchaseMvpModule,
  purchaseCycleProgressModule,
  purchaseCyclePreflightModule,
  detailPageSaasTestModule,
  detailPageSaasTest260807Module,
];

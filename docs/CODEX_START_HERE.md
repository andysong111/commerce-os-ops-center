# Codex Start Here — Commerce OS persistent context

신규 등록 시 도매1 온채널, 소매1 SSG의 A18 계정과 전송 후 확인은 [온채널과 SSG 신규 등록 확인](shopling-registration-review-20261222.md)을 참조한다. 2026-12-29부터 온채널도 표준매핑을 우선하고 미매핑 시 쇼핑몰기본정보의 분류로 전송한다. 분류 대조 대기를 상품 재전송으로 처리하지 않는다.

2026-12-22 샵플링 상품등록·수정 대상 변경안은 [온채널·SSG 계정 대조](shopling-onchannel-ssg-20261222.md)를 참조한다. 신세계몰(SSG)은 기존 소매1과 같은 코드다. 배포 전후와 기존 전송 접수의 범위를 구분한다.

2026-12-20 품절·판매중의 후속 점검은 [마켓 반영 점검](stock-market-followup-20261220.md)을 먼저 읽는다. 원본 접수는 중복 전송을 막는 경계로 유지하고, 최신 A21 결과와 발주차시 6단계 판매글 증거를 따로 보존한다. PR #1902에서 HF109와 마켓 반영 점검을 배포했다. 확장 설치 후 실계정 A21 대조는 미확인이다. 도매의신은 상품코드별 판매중과 품절/단종 필터를 대조해야 한다.

재고 화면의 ‘재고 저장 없이 품절 전송’은 최신 통합 입력 전체가 첫 상품상태 묶음의 검색에서 실패하고, 기존 품절 확인과 남은 상품번호가 일치할 때만 표시한다. 사용자가 누르면 현재 원장·상품 연결·품절을 재검증하고 원본 요청당 한 번만 별도 전송 지시를 저장한다. 재고 초기화 이력은 그대로 둔다. 팝업·접수 흔적이 있거나 부분 완료라면 이 경로로 진행하지 않는다. tests/shoplingStockA21Recovery.test.mjs가 중복·누락·기존 접수 차단을 검사한다.

2026-12-18 재고 확장 HF108(v0.6.68)에서 A21 다중 상품번호는 같은 검색 폼의 OR검색을 지정하고 응답에서도 확인한다. HF107에서는 저장과 샵플링 상품 상태 변경 이후 첫 번호만 조회되어 4개 B코드가 모두 마켓 팝업 전에 멈췄다. 저장 전 조회 통과와 마켓 접수는 별개다. 배포 ZIP의 기본·재주입 스크립트를 tests/shoplingStockStateHf108.test.mjs로 검증하고, 누락을 미존재로 간주하지 않는다. 실제 접수는 원본 영수증으로만 판정한다.

재고 일괄 입력의 B코드 색인에만 남은 상품번호는 저장 전과 실행 직전에 대조한다. 2026-12-18 BCH7-1의 118098, BAG4-1의 119630이 처음 확인된 사례다. 같은 B코드에 현재 판매중 또는 품절인 상품이 있고, 빠진 상품을 번호로 다시 조회해도 없고, 전체 마켓 연결 조회가 누락 없이 0건일 때만 이번 대상에서 제외한다. 제외 번호도 전송 계획에 서명한다. 명시한 상품번호, 단종 처리로 고정한 대상, 연결이 남은 상품과 불완전한 응답은 중단한다. 색인은 수정하지 않는다. 커머스 OS의 품절 재고 기준은 0이며 샵플링에는 수량을 쓰지 않는다.

BAE3-3(AAA193)는 1P 단종 후 4P만 남은 단품이다. 샵플링 9개 혼합 상품에는 같은 B코드의 미사용 1P가 남는다. 서명한 품절·판매중 계획은 기존 옵션번호와 선택값을 확인하고 4P 상품 상태만 대상으로 삼는다. 미사용 행도 변경 감지에 포함하고 판매종료 1P 6건은 건너뛴다. 과거 색인 118400·118401·118402는 상품과 마켓 연결이 모두 없는지 다시 조회한다. 상품이나 옵션이 달라지면 자동으로 범위를 넓히지 말고 `shoplingStockBatchPlan.ts`의 대상과 `tests/shoplingStockBatchPlan.test.mjs`의 실제 사례를 함께 대조한다. 원장 단종과 마켓 송신 접수는 따로 확인한다.

상품출시 진행관리의 상품상세에서 옵션 표 아래 **B코드별 판매원가 고정**을 열면 이 상품의 저장된 B코드별 원가를 조회·추가·수정·해제할 수 있다. 발주차시 6단계와 같은 원장을 사용하며 입고원가와 별도로 저장한다.

6단계의 `남은 항목 보기 (저장 기록)`는 해당 차시의 기존 송신·실판매 확인 기록을 현재 정책과 대조한다. 반영 일치와 운영 제외는 집계에 유지하고, 남은 목록에는 확정 변경과 미확인 연동을 표시한다. 새 입고 또는 등록·재연결을 조사할 때는 `실입고 전체 대조 테스트 (송신 없음)`을 사용한다.

6단계의 **잔여 상품 전 마켓 계정 대조 (송신 없음)**는 샵플링 매뉴얼의 몰코드와 내부 계정 목록의 합집합으로 연동을 찾는다. 소매1 사이드미러 스퀴즈 120601은 가격정책 목록에 없던 TEMU 연동 3375795가 있었다. 기존 11월 대기 상품 외의 계정은 **차시 전체 계정 보기**에 남는다. 정책·판매단위·구매 옵션이 확인된 변경만 사용자가 **확정된 잔여 계정만 실제 송신**에서 실행하며, 과거 접수 결과가 불명확하면 먼저 그 결과를 대조한다. 계정 미조회·정책 미확정은 자금마감 증빙으로 사용할 수 없다.

6단계는 확정 정책가와 마켓 기본가가 일치해도 판매중·옵션 변경이 확인되면 미리보기에 포함한다. 도매꾹 공급사코드·옵션 추가금은 최초 저장 전 보류 근거 또는 정확한 마켓 거절 영수증이 있는 연동만 복구한다. 다음 차시의 전용 코드는 지난 분리 기록과 현재 단독 연결을 재조회해 재사용한다. 공급사코드가 API 저장 후에도 그대로면 OPS의 상품수정 링크에서 자사상품코드를 중복확인·저장하고 `수정값만 확인 (송신 없음)`으로 대조한다. 보류된 코드와 소유 상품이 모두 일치하면 `수정한 공급사코드 확인·미송신 건 이어가기`에서 실제 송신한다. 진행 기록이 있는 차시는 기존 작업 범위를 유지한다.

11월 은세척천 `116552`의 최소주문 예외는 OPS 6단계에서 실행한다. 샵플링 A25 연동 `3346725`가 가리키는 A15 설정 `11344`를 재조회하고 50개를 63개로 임시 저장한다. 80원 가격 송신은 한 번만 시도한다. 원래 결과창을 확인한 뒤 기본설정을 50개로 복원·재조회한다. 결과창 미확인 시에는 기본수량만 복원하고 송신 결과를 보류한다. 샵플링 결과와 마켓 실구매가 검증은 별개로 기록한다.

6단계의 ‘확정 정책가 원장 수정·실제 송신’은 미리보기에서 식별된 인상·인하 연동만 처리한다. 실입고 전표와 정책, 원래 상품·계정·옵션 및 현재 마켓 구성을 재확인한다. API로 필요한 필드만 저장하고 다시 읽은 뒤, 연동번호 하나씩 A21 원래 결과창을 확인한다. 같은 옵션의 판매상태와 추가금은 한 번에 송신한다. 송신 결과와 실제 판매페이지 대조는 각각 기록하며, 확인 필요 건은 성공 집계에서 제외한다. 운영 마켓에는 사용자가 실제 송신 버튼을 눌러야 적용된다.

6단계 수정 대상표의 ‘송신 전 미리보기 (송신 없음)’는 정책 기본가가 확정된 가격 차이만 조회한다. 입고 옵션 구성과 마켓 계정 연결을 API로 재확인하고, 같은 샵플링 상품번호의 쇼핑몰별 저장가와 소비자가를 A21 읽기 창에서 한 번 확인한다. 조회 시점의 마켓 구매가와 원장 수정 필요 여부는 따로 표시한다. 기본가가 미확정인 상품은 기존 수정 대상표에 남는다.

6단계 ‘저장된 대조로 수정 대상표 보기’는 선택 차시의 완료된 마켓 조회를 재사용한다. 조회 당시 상태와 최신 입고원가·계정별 정책을 비교하여 연동번호별로 집계한다. 샵플링 단체 접수나 영수증 누락만으로 재송신을 결정하지 않는다. 상품번호의 판매 구성이 미확정이면 개당 정책가와 실제 옵션 구매가를 보여주고 최종 기본가는 비워 둔다.

발주차시 6단계의 실제 반영 표는 샵플링에 연결된 모든 운영 마켓과 계정을 포함한다. 가격·판매상태·옵션 상세는 독립 조회에서 확인한 필드만 집계한다. 계정이나 상품번호가 다르거나 판매자 자료가 필요한 연동은 표에 미확인으로 남긴다. 11월 회귀 기준은 22개 마켓, 43개 마켓·계정 조합, 중복 없는 4,481개 연동이다.

A21 0.5.32의 `자사상품코드 자동 수정`은 완료된 공급사코드 작업의 저장 불일치만 대상으로 한다. OPS 대기열에서 한 상품씩 A4의 원본 상품과 도매 그룹, 기존 코드를 확인하고 해당 행의 중복확인 후 한 번 저장한다. 저장 권한은 서버에 먼저 기록하고 상품코드와 자사코드 양방향 API 조회로 확인한다. 마켓 송신은 별도 버튼으로 시작한다.

2026-12-05 이후 시작하는 발주차시 6단계는 실입고 전표에서 출발해 샵플링 등록일 전 구간·상품번호·마켓 계정·옵션을 대조한다. 운영자는 `실입고 전체 대조 테스트 (송신 없음)`으로 점검한다. 새 차시는 실송신을 열기 전까지 읽기 전용이며, 이미 시작한 차시는 원래 작업표를 사용한다. 새 송신 흐름은 원장에 판매상태와 정책가를 저장하고 재조회한 뒤 상품 판매중 → 옵션 판매상태·추가금 → 쇼핑몰별 가격 순으로 전송한다. 한 번에 한 상품의 마켓 행을 최대 100개 처리한다. 원래 결과창의 접수와 마켓의 실제 판매가·판매상태를 별도로 확인하며 독립 조회 자료가 없는 마켓은 미확인으로 남긴다. 검증은 `tests/monthly-price-receipt-universe.test.mjs`와 `scripts/receipt-manual-browser-check.mjs`에서 실행한다. 아래 200행·옵션 재송신 절차는 기존 작업표에 적용한다.

2026-12-04 이후 새로 확정하는 입고는 B코드별 입고 직전 정확재고와 원가, 실입고 수량과 확정 입고원가로 판매 기준원가를 계산한다. 처음 전환할 때 기존 재고가 불확실하면 실입고 수량과 원가로 시작한다. 이후 판매를 차감하고 다음 입고를 더한다. 판매 집계가 지연되면 정확재고 확인을 기다린다. 실제 전표, 기존 출시 전용 판매원가, 운영자가 직접 설정한 고정원가는 용도별로 보존한다. 회귀 검증은 `tests/monthly-price-receipt-stock.test.mjs`에 있다.

발주차시 6단계의 자동·수동 송신 순서는 상품 판매중 → 다중옵션 상품의 입고 옵션 → 쇼핑몰별 판매가 수정 → 가격 반영 후 옵션이다. 원장 저장과 재조회는 API와 기존 가격 조회기를 사용한다. 자동 송신은 A21 확장 0.5.28을 사용한다. API 저장·재조회 뒤 검증한 상품연동번호를 단계마다 200행씩 처리하고 마지막 묶음은 잔여 행만 보낸다. 원래 송신창의 단계별 종료 문구와 전체 행의 성공·거절이 일치한 후 다음 묶음으로 진행한다. 원본 접수 뒤 응답이 끊기면 같은 묶음의 결과를 다시 조회한다. 수동 송신은 운영자가 A21 원래 결과창을 확인한 뒤 해당 차시에 기록한다. 판매중 전에 보낸 옵션 접수는 이후 옵션 접수로 인정하지 않는다. 이미 진행 중이던 작업표는 원래 접수 기록을 대조하고 마지막에 기존 작업표 완료 확인을 사용한다.

2026-12-03 입고 판매중 대기열. BCD8-1은 옵션 34행의 결과가 기록된 뒤 상품 판매중 팝업이 열리지 않아 보류됐다. 원장에 확인된 옵션 접수와 별개로 상품은 보류를 유지한다. 원래 옵션 결과창의 종료와 확장의 유휴 상태를 확인하면 다음 입고건이 진행한다. 같은 샵플링 상품번호는 기존 중복 방지 조건을 적용한다.

2026-12-03 샵플링 자동닫기. 재고 v0.6.67은 원래 송신 영수증으로 배정된 팝업의 결과가 끝난 뒤 정리한다. A21 가격 v0.5.27과 SEO v0.3.50은 작업 탭만 정리한다. 이전에 열렸거나 소유권이 확인되지 않은 창은 일괄 정리하지 않는다. 실행 중인 작업이 끝난 뒤 확장을 교체한다.

2026-12-03 판매·가격의 B코드별 매출·클레임 카드는 샵플링 주문·클레임 수집일 기준의 월별 일 집계를 보관합니다. 발주 분석용 자료의 단위, 미연결 처리와 운영 적용 절차는 [집계 기준과 검증 기록](worklogs/bcode-sales-claims.md)에 있습니다.

2026-12-03 B코드별 고정 판매원가. 발주차시 6단계에서 운영자가 개당 원화를 입력한다. 직접 해제할 때까지 기존 상품은 판매중·옵션 송신 후 현재가를 유지하고, 신규 등록은 고정 원가와 판매 단위 및 마켓별 정책을 사용한다. 공통 가격을 쓰는 기존 상품에 고정 옵션이 섞이면 그 상품의 자동 가격변경을 보류한다. 실제 입고원가는 입고 원장에 보존한다.

2026-12-03 입고 판매중 접수 지연. BBC4-3에서 마지막 샵플링 접수와 업무센터 기록 사이에 약 11분이 걸렸다. v0.6.66은 완결된 작업의 영수증을 확장 저장소에 보관하고, 같은 출처의 업무센터에서 서버 확인까지 전달한다. 창을 다시 열면 미확인 영수증부터 전달한다. 각 기록은 차시·작업·B코드와 원래 팝업 증빙으로 검증한다. 서버는 해당 작업의 원장만 읽는다. 옵션 결과표 경로에서는 각 단계의 `tableSampleAt`, `workerFirstSampleAt`, `workerConfirmedAt`, `acceptedAt`와 최종 `workerFinishedAt`, `opsReceivedAt`를 비교할 수 있다. 관측값이 없는 단계는 집계에서 제외한다. 다음 20건에서 옵션·상품상태를 나누어 확인한다. 진행 중인 전송을 끝낸 뒤 확장을 교체한다.

This repository is used for a long-running Commerce OS project that has been developed across ChatGPT conversations, Codex sessions, browser tests, production incidents, and GitHub work.

This file exists so a fresh Codex session can continue naturally without asking the owner to repeat the whole history.

2026-12-02 입고 전송 복구. 옵션 원본 송신 뒤 늦게 도착한 A21 목록의 팝업 시간 초과가 정상 작업을 종료시켰다. 재고 확장 v0.6.65는 해당 배정의 탭·프레임·옵션·상품번호와 원본 송신을 대조해 기존 결과 조회를 계속한다. 이전 버전에서 중단한 차시는 원래 브라우저에서 저장된 시작 계획과 종료 기록을 대조한다. 해당 팝업의 종료 및 확장 유휴 확인 후 대기열을 진행하며 보류 상품과 겹치는 상품번호는 재전송하지 않는다. 판매중 접수와 가격·옵션까지 완료한 B코드의 수를 각각 표시한다.

## Source priority

2026-12-02 입고 판매중 계획 조회가 60초를 넘기면서 BBB2-2가 대기로 남았다. 운영 API는 같은 브라우저 요청의 계획과 접수 기록을 구분한다. 게이트웨이 응답이 유실되면 같은 요청 키로 저장된 계획을 먼저 확인하고, 확장 송신은 한 번만 시작한다. 품절·판매중 새 전송은 v0.6.64 이상에서 실행한다. A21 가격 확장 v0.5.26은 복구 시에도 드롭다운의 선택 값 E와 원래 팝업 값을 확인한다.

2026-12-02 BGD1-1 품절 실행에서 샵플링 상품상태 API 처리 뒤 A21 목록 검색 전에 중단된 기록을 확인했다. 재고상태 확장 v0.6.64는 새 `tsmt_sale_price_tp` 드롭다운에서 ‘쇼핑몰별 판매가’인 E를 선택하고 선택 결과를 확인한다. 이전 라디오 화면도 지원한다. 상품·옵션 송신의 완료 기준은 해당 전송의 원본 팝업 접수다. 이전 확장 패키지는 `/api/shopling-stock-state-sync/download-hf103`에서 받을 수 있다.

발주차시 6단계의 판매중 전송은 B코드별 시작·종료·사전 보류가 원장에 저장될 때 화면의 대기 수를 갱신한다. 실패가 기록된 상품은 보류하고 샵플링 작업 종료와 로그인 상태를 확인한 뒤 독립 상품을 이어간다. 동일 상품의 앞선 송신이 불명확하면 겹치는 상품번호는 계속 보류한다. 송신 결과 자체가 불명확하거나 작업창 준비 실패가 재확인 뒤에도 반복되면 남은 대기 건을 보존한다.

발주차시 6단계에서 실입고 전체 전송을 시작하면 기존 가격 송신 기록을 먼저 대조하고, 실입고 B코드의 판매중 전송과 가격·옵션 송신을 순서대로 진행한다. 완료 수는 각 B코드의 판매중 전송 계획에 포함된 모든 상품번호와 가격·옵션 송신 기록을 대조해 계산한다. 같은 업무용 브라우저에서 해당 차시를 다시 열면 차시 ID와 확정 입고 목록이 일치하는 경우에만 이어간다. A21 v0.5.25는 목록과 팝업의 상태 저장을 직렬화한다. 창이 열린 직후 늦은 검색 기록이 도착한 경우 원래 작업 프레임과 열린 팝업의 선택 행과 가격 기준을 대조한다. 확인이 어려운 원본 송신은 보류 사유를 기록한다. 회귀 검증은 monthly-price-extension.test.mjs, receipt-on-sale.test.mjs와 monthly-price-browser-check.mjs에 있다.

발주차시 가격 전송(v0.5.24)은 이번 차시의 상품·옵션 판매중 접수와 샵플링 판매 상태, 저장된 목표가를 확인한 뒤 진행한다. 각 상품의 판매가 및 옵션 수정 송신은 원본 팝업 응답과 해당 작업의 완료 문구로 확정한다. 마켓 실패 표시는 기록하며 자동 재전송하지 않는다. A21 목록의 드롭다운 또는 기존 라디오에서 쇼핑몰별판매가를 선택한다. 차시 상품은 이미 확인한 판매상태를 다시 전환하거나 품절로 복구하지 않는다. 2026-12-02 확인한 A21 드롭다운은 E가 쇼핑몰별 판매가, J가 최종전송 판매가다. 이전 라디오에서 사용한 J 고정 검사가 개편 화면의 올바른 E를 거부했다. 목록에서 읽은 값과 동일 상품의 원본 팝업 값이 일치해야 판매가 수정 송신을 진행한다. 검색 전 중단이거나 판매가 기준 검사에서 송신 전에 멈추고 원래 팝업이 닫힌 기록만 대기로 복구한다.

When sources conflict, use this order:

1. The owner's latest explicit instruction in the current session.
2. Current production behavior and direct evidence from the real Shopling/Commerce OS UI.
3. Current `main` code, migrations, tests, CI, and deployed configuration.
4. `AGENTS.md` safety and verification rules.
5. `docs/commerce-os-master-context-20260929.md`.
6. Older plans, handoff notes, screenshots, and historical chat summaries.

Never preserve an old plan merely because it is documented if current code or direct live evidence disproves it.

### Shopling 상품·옵션 전송 HF102 (2026-11-27)

상품번호별 전체 옵션을 실시간 조회해 품절·판매중 전환을 계획한다. 동일 상품의 옵션 접수가 끝난 뒤 마지막 B코드에서 필요한 상품상태 전송을 실행한다. BCD8-1·BCD8-2 실조회와 롤백 기준은 [HF102 운영 기록](shopling-stock-state-hf102-20261127.md)에 있다.

### Shopling stock-state HF95 handoff (2026-11-19)

- 운영 v0.6.56에서 B코드 1건이 `SHOPLING_STOCK_EXTENSION_NOT_IDLE`, `성공 0/1 · 실패 0 · 미시작 1`로 전송 전에 중단됐다. 화면의 `연결됨`은 content script READY만 뜻했고 서비스워커 응답 가능 여부를 증명하지 못했다.
- 실제 Chrome에 운영 ZIP을 설치한 비교검사에서 v0.6.54는 STATUS 응답이 왔지만 v0.6.56은 READY 뒤 모든 runtime 메시지가 시간초과됐다. HF94가 `background-v099.js`를 다시 감싼 한 단계의 `importScripts`를 추가하면서 누적 로딩 체인이 Chrome 서비스워커 초기화를 깨뜨린 것이 직접 원인이다.
- HF95 v0.6.57은 검증된 `background-v099.js`와 HF94 IDLE 계층을 하나의 `background-v101.js`로 평탄화한다. 루트 import는 다시 1개만 유지한다. 페이지 브리지는 백그라운드가 2초 안에 응답하지 않으면 `HF95_IDLE_STATUS_RESPONSE_TIMEOUT`을 명시적으로 반환해 READY-only 대기를 숨기지 않는다.
- 로컬 실제 Chrome 검사는 `statusProbeOk: true`, `idleConfirmed: true`, v0.6.57 서비스워커, 외부 Shopling 쓰기 0건을 확인했다. CI 대상 58개 회귀파일, TypeScript, 변경 파일 ESLint, 125개 정적 페이지 프로덕션 빌드도 통과했다.
- HF95 당시 기존 중단 세션은 외부 전송 전에 멈췄고 평탄화된 worker/IDLE 확인까지 완료했다. 이 버전은 현재 HF96으로 대체됐으며 상세 이력은 `docs/shopling-stock-state-hf95-20261119.md`에 있다.
- HF96 v0.6.58은 같은 직렬 B코드가 중복 준비되며 이미 열린 정상 팝업을 `baselineTabIds`로 오판한 `HF92_EXACT_POPUP_OWNER_CHANGED` 사건을 수정한다. 신선한 HF90 영수증이 동일 job·execution·상품종류·goods-key 묶음·A21 목록창·팝업·opener·assignment를 모두 증명할 때만 파란 전송 직전 소유권을 복구하며, 하나라도 다르면 외부 전송 0회로 차단한다.
- 실제 `BCC5-1` 판매중 12개 goods key 회귀에서 원본 commit 1회, 영수증 누락·다른 팝업·goods-key 변경은 commit 0회를 확인했다. 설치 후에는 v0.6.58 연결 확인 → Shopling 로그인 확인 → 실패 B코드 1건 카나리 → 원본 접수와 Commerce OS `1/1` 확인 순서로 진행한다. 상세는 `docs/shopling-stock-state-hf96-20261119.md`에 있다.
- HF97은 원본 파란 전송 접수 영수증 뒤 Shopling 결과표 일부 행이 실패한 건을 Commerce OS 전송 실패로 재분류하던 문제를 수정한다. 정확한 팝업·작업·goods-key·확인창·전송 함수 영수증과 균형 잡힌 종료 결과표가 모두 맞을 때만 전송 접수 성공으로 집계하고, 마켓 실패 수는 황색 경고로 별도 표시한다. 실제 실패 B코드·단계·코드는 같은 실행 요약 바로 아래 표시하며 영수증이 확인된 건은 재시도하지 않는다. 상세는 `docs/shopling-stock-state-hf97-20261119.md`에 있다.
- HF98은 `BAF3-3`처럼 전송 전 API 상태검증에서 차단된 건의 실제 Shopling 상태 코드를 보존한다. 화면은 중단 위치·확인 상태·실패 원인·파란 전송 여부·다음 조치를 분리해 표시하며, 과거에 상태 원문이 이미 유실된 결과는 추정하지 않는다. v0.6.58 확장은 그대로 사용하고 Commerce OS 서버/UI만 갱신한다. 상세는 `docs/shopling-stock-state-hf98-20261119.md`에 있다.
- HF99 v0.6.59는 공식 Shopling 상품상태 `E=판매종료` GOODS KEY를 판매중·품절 양쪽 작업에서 API 변경과 A21 전송 대상에서 제외한다. 같은 B코드의 B/C 상품은 계속 직렬 처리하고, 전부 E이면 A21을 열지 않은 정상 완료 영수증을 남긴다. E 이외의 비정상 상태는 기존대로 실패 폐쇄한다. 상세 근거와 배포 후 1건 카나리는 `docs/shopling-stock-state-hf99-20261119.md`에 있다.
- HF100 v0.6.60은 실제 `BCC5-2` 판매중 실행에서 정확한 A21 팝업이 열렸는데도 초기 파란 전송 소유권 검사가 같은 작업의 재준비 팝업을 타 작업으로 오판해 버튼을 누르지 않은 사건을 수정한다. 신선한 HF90 영수증이 동일 job·execution·상품종류·goods-key 묶음·A21 목록창·팝업을 모두 증명할 때만 초기 소유권을 복구해 원본 파란 전송을 정확히 1회 실행하며, 영수증 누락·다른 팝업·상품키 변경은 전송 0회로 차단한다. 상세는 `docs/shopling-stock-state-hf100-20261119.md`에 있다.
- HF101 v0.6.61은 HF100 초기 검사는 통과했지만 팝업 프레임 확인 중 같은 `BCC5-2` 준비가 다시 저장되며 HF90 팝업 영수증을 덮어써 최종 `HF92_EXACT_POPUP_OWNER_CHANGED`로 멈춘 사건을 수정한다. 초기 검사에서 확인한 정확한 소유 증거를 그 한 번의 실행 동안 변경 불가능하게 보존하고, 현재 job·execution·상품종류·goods-key 묶음·A21 목록창·팝업이 계속 같을 때만 늦은 같은 작업 저장을 복구한다. 다른 상품키·목록창·팝업 claim은 외부 전송 0회로 차단한다. 상세는 `docs/shopling-stock-state-hf101-20261119.md`에 있다.

### Shopling stock-state HF94 handoff (2026-11-18)

- v0.6.55 연결 상태에서 B코드 3건 실행이 첫 건도 시작하지 못하고 `SHOPLING_STOCK_EXTENSION_NOT_IDLE`, `성공 0/3 · 실패 0 · 미시작 3`으로 중단됐다. READY 신호는 왔지만 기존 전체 상태 응답이 누락되면 브리지가 조용히 끝나 STATUS를 보내지 않는 것이 직접 원인이었다.
- HF94 v0.6.56은 매 B코드 시작 전에 백그라운드 저장소에서 실행 소유권만 읽는 전용 최소 상태 영수증을 보낸다. `statusProbeOk: true`와 `idleConfirmed: true`가 모두 없으면 READY나 기존 `active: null`만으로 절대 시작하지 않는다.
- RUNNING 잠금은 같은 정확한 jobId의 종결 영수증이 시작시각 뒤에 저장된 경우에만 해제한다. 다른 작업 영수증이나 살아 있는 작업은 보존해 중복 전송을 막는다.
- B코드 한 건씩 직렬 실행, 정확 팝업·탭·프레임 소유권, 원본 Shopling 전송 영수증 책임 경계는 그대로다. 중단된 3건은 외부 전송 전에 멈췄으므로 기존 2차 시도를 누르지 않고, v0.6.56 설치·새로고침 후 신규 1건 카나리부터 확인한다.
- 상세 원인·계약·검증 절차는 `docs/shopling-stock-state-hf94-20261118.md`에 있다.

### Shopling stock-state HF93 handoff (2026-11-18)

- v0.6.54 실제 42건 실행은 `37/42`에서 A21 `가격조정 원본 검색 제출 → 전체 정확일치 행 선택` 문구로 오래 머물렀고, Shopling은 `수정 전송할 자료를 선택하여 주세요.` 경고를 표시했다. 가격 변경 작업은 아니며 가격전송에서 검증한 A21 상품 원본 검색기를 재사용한 내부 명칭이었다.
- 직접 원인은 정확행 선택과 빨간 `상품 수정전송` 신뢰 클릭 사이에 기존 팝업 점검·상태 저장이 끼어 있고, 클릭 직전 선택 상태를 다시 읽지 않은 것이다. Shopling이 그 사이 목록을 다시 그리면 행 선택이 풀려도 빨간 버튼을 눌렀고, 실제 팝업이 없는데 8초 대기와 6초 재시도가 이어져 전체 진행이 느려졌다.
- HF93 v0.6.55는 선택 행 수와 조회 건수를 신뢰 클릭 경계로 넘긴다. 빨간 버튼 직전에 정확 goods key 행을 Shopling MAIN world에서 최대 3회, 240ms 안에 재선택·재검증하며 확인되지 않으면 외부 클릭을 하지 않는다.
- 그래도 Shopling의 정확한 `수정 전송할 자료를 선택하여 주세요.` 경고가 나오면 자동으로 닫고 8초 팝업 대기를 생략해 해당 B코드만 즉시 재시도 대상으로 남긴다. 정확한 새 팝업이 이미 열렸으면 기존 HF92 영수증을 우선해 다시 클릭하지 않는다.
- 사용자 진행 문구는 `A21 상품 원본 검색`으로 바꾼다. 가격은 읽거나 쓰지 않는다. B코드 한 건씩 직렬 처리와 정확 팝업·원본 파란 전송 영수증 책임 경계는 그대로 유지한다.
- 현재 42건 실행은 중간에 확장을 교체하지 않는다. 코드·회귀·빌드·ZIP 검증 뒤 기존 실행이 종결되면 v0.6.55를 설치하고 신규 1건, 이어서 2건 카나리로 확인한다. 상세 근거는 `docs/shopling-stock-state-hf93-20261118.md`에 기록한다.

### Shopling stock-state HF92 handoff (2026-11-18)

- HF91 뒤 실제 B코드 2건은 확장 START가 한 건씩 순차 실행됐지만 모두 실패했다. 따라서 다건 병렬화가 직접 원인은 아니었다.
- `BDE7-1`은 정확한 A21 수정전송 팝업까지 열렸으나 파란 전송 완료 확인이 제한시간 안에 끝나지 않았고, `BDE7-2`는 빨간 `상품 수정전송` 신뢰 클릭 중 Chrome CDP가 `Detached while handling command`로 끊겼다.
- HF92 확장 v0.6.54는 CDP가 끊겨도 정확한 새 팝업이 실제로 열렸으면 그 팝업을 클릭 성공 영수증으로 인정한다. 이어서 공유 스캐너 잠금을 기다리지 않고 그 팝업의 정확한 프레임에서 원본 파란 전송 함수를 직접 실행한다.
- Commerce OS는 v0.6.54 미만 확장 실행을 막고, 입력이 여러 건이어도 확장 START에는 B코드 한 건만 전달하는 HF91 엄격 직렬 정책을 유지한다.
- 코드·단위 테스트·프로덕션 빌드·로컬 ZIP 생성 검증은 통과했다. 실제 Shopling 외부 전송은 배포 후 v0.6.54를 설치한 단일 B코드 카나리에서 확인하기 전까지 성공으로 보고하지 않는다. 상세 근거는 `docs/shopling-stock-state-hf92-20261118.md`에 있다.

### Shopling stock-state HF91 handoff (2026-11-18)

- HF90 확장 v0.6.53의 단일 B코드 실행은 실제 Shopling 전송과 Commerce OS `전송 접수 완료 1/1건`까지 확인됐다.
- 다건 실패의 직접 원인은 Commerce OS가 같은 모델 옵션 B코드를 실행 직전에 HF87 묶음으로 다시 합쳐 하나의 확장 START에 넣은 것이었다. 화면의 직렬 안내와 실제 payload 경계가 달랐다.
- 현재 통합 입력과 운영 큐는 모델번호가 같아도 확장 START 한 번에 B코드 정확히 1건만 전달한다. 터미널 결과 저장·배치 해제·확장 idle 확인 뒤 다음 B코드를 시작하며 성공 건은 재시도하지 않는다.
- 확장 프로그램은 HF90 v0.6.53을 유지한다. 새 확장 설치 없이 Commerce OS 배포만으로 적용되는 조율 수정이다.
- 자동 검증 뒤 실제 같은 모델 B코드 2건 카나리에서 `접수 완료 2/2건`을 확인하기 전에는 다건 완전 성공으로 보고하지 않는다. 상세 근거는 `docs/shopling-stock-state-hf91-20261118.md`에 있다.

## Mandatory reading by task

Before changing Shopling, purchase-cycle, monthly pricing, stock-state, Product Master, B-code, warehouse-location, or Local Agent code, read:

- `AGENTS.md`
- `docs/commerce-os-master-context-20260929.md`
- the closest current runbook/plan for the affected subsystem
- the actual code and regression tests on current `main`

For Product Master / B-code / warehouse-location work also read:

- `docs/product-master-bcode-warehouse-handoff-20260929.md`
- `docs/warehouse-map-stock-status-20261026.md` when changing warehouse-map sale-status buttons or the HF32 bridge

For Shopling monthly price work also read:

- `docs/shopling-price-bulk-operations-runbook.md`
- `docs/shopling-price-simple-one-click-auto-plan.md`
- `docs/shopling-price-bulk-roadmap.md`
- `local-agent/README.md`

For purchase-cycle work also read:

- `docs/handoffs/purchase-cycle-stage7-11-codex-handoff-20260929.md`
- `docs/purchase-cycle-2026-10-01-predevelopment.md`
- `docs/purchase-cycle-2026-10-01-review-hardening.md`
- `docs/purchase-cycle-preflight-complete-month-read.md`

## Owner interaction rule

The owner wants intervention minimized.

Proceed through reversible engineering work, tests, branch creation, PR creation, and ordinary merge work without repeatedly asking for confirmation when no business judgment is required and the repository safety rules are satisfied.

Stop and ask only at a real owner decision boundary, especially:

- destructive production data operations
- production schema changes not already explicitly approved
- actual purchase/payment/order execution
- authentication/security weakening
- firewall or external network exposure
- a policy choice with business consequences
- a change that cannot be safely reversed

Do not ask the owner to repeat project history that is already persisted in this repository.

When owner intervention is genuinely required, explain it at roughly Korean high-school freshman level. Lead with the current stage, why automation must stop, the owner's exact 1~3 actions, and the observable completion signal. Keep internal technical details secondary unless they are needed for the action.

## Current hot path

As of 2026-10-25:

- 중국 재발주 운영은 달력월 1회 제한이 아니라 주문할 수 있을 때 여는 `발주차시` 기준이다. 운영자는 `이번 발주차시 시작`에서 총 사용 현금과 신규상품 소싱예산 비율을 입력한다. 시스템은 최신 판매·클레임·재고·진행 중 주문을 자동 준비한 뒤 발주초안을 연다. 월간 방식이 2026년 8월 판매분까지 반영했으므로 첫 전환 차시의 판매수집 시작일은 `2026-09-01`이다. 이후 새 차시는 `가장 최근 입고확정 차시의 계산 시작일 다음 날 이상·이번 발주시작일 미만`의 새 판매 근거를 사용한다. 예를 들어 2026-10-26에 시작한 차시가 실제 발주·입고확정까지 끝나면 다음 차시는 2026-10-27부터 계산한다. 주문만 했거나 입고가 끝나지 않은 차시와 폐기 Draft는 판매수집 경계를 옮기지 않는다. 같은 Draft 재계산은 최초 차시 경계를 유지하되, 전환 초기에 잘못 저장된 최근 30일 임시 경계는 2026-09-01로 교정한다. 발주 가능 금액은 완료된 달의 정상매출 50%를 월별로 적립해 이월하며 실제 `ORDERED` 기록만 누적 잔액에서 차감한다. 같은 달 복수 발주가 가능하고 Draft 미리보기·재계산은 잔액을 차감하지 않는다.
- 내부 중국 발주초안에서는 B코드·모델명·모델번호·판매옵션과 함께 `많음 / 보통 / 적음 / 품절` 대략 재고를 버튼으로 선택한다. `재고상태 저장 후 발주안 재계산` 한 번으로 발주 계산용 추정치만 저장하고 같은 차시 Draft를 교체한다. 같은 요청에서 막 저장한 재고상태는 원장 재조회 지연과 무관하게 즉시 계산 입력으로 전달한다. 파란 버튼은 재계산 대기, 초록 버튼은 저장·적용 완료이며 초록 선택은 다음 차시 재사용을 위해 재계산 후에도 남는다. 저장된 대략 재고는 운영자가 바꾸기 전까지 발주계획 판단으로 계속 우선 적용하고, 이후 정확수량 기준점이나 판매·입고 이동이 생겼다는 이유만으로 계산 엔진이 조용히 무시하지 않는다. 숫자로 직접 입력한 일회성 추정수량만 더 최신의 정확수량·재고이동에 의해 만료된다. 이때 사용자가 고정한 상품·수량은 보존하고, 그 사이 최신 판매판정에서 새로 추천된 입력대기 상품도 우선순위대로 보충한다. 이 입력은 Shopling 판매상태를 바꾸지 않는다.
- 검토 Draft는 최대 500개 대략 재고 입력을 받으며 Product Master 조회는 100개, 재고 원장 저장은 50개 단위로 나눈다. 물리 적재 위치 때문에 같은 옵션이 여러 B코드를 쓰는 검증된 별칭은 후보·교체 스냅샷·수동 재계산·최종 저장 모두에서 대표 B코드 한 줄로 통합하고, 별칭 위치의 수량은 추가 수요로 합산하지 않는다. 현재 검증 별칭은 `BBD4-3 → BBD4-2`이다.
- 발주안 재계산에서 고정수량으로 보존할 수 있는 값은 명시적으로 확인된 사용자 수정, 수동 B코드 추가, 확정 신규소싱뿐이다. 과거 화면 표시용 수량 덮어쓰기나 출처가 불명확한 기존 자동수량은 사용자 지시로 승격하지 않고 최신 매출·재고 전략으로 되돌린다. 새 Draft에는 확인된 고정수량 B코드의 출처를 함께 기록해 이후 재계산에서도 수동 지시와 자동 추천을 구분한다.
- 수량 고정 출처 버전이 2보다 낮거나 없는 과거 확인 목록은 오염 가능성이 있는 이전 데이터로 취급한다. 해당 줄이 수동 추가 또는 확정 신규소싱인 경우에만 수량을 보존하고, 나머지는 최신 정책으로 다시 계산한다.
- 발주초안 작업 순서는 `대략 재고 → 수량·5/10단위 → 빠진 B코드 수동 추가 → 한 번 재계산 → 5-1 원가·운임 기록 → 최종 예산 재계산 → 5-2 장바구니 담기`이다. 수동 추가·직접 수정 수량은 사용자 고정값으로 예산을 먼저 사용하고, 자동 추천품목만 남은 예산에 맞춘다. 5-1 뒤 상품대금 한도를 넘으면 5-2를 막고 수량 재조정을 요구한다. 5-2는 확정수량과 옵션을 1688 장바구니에 맞추는 단계까지만 실행하며 주문 제출·결제는 사용자가 직접 한다.
- 판매 귀속은 쇼핑몰 주문의 `옵션자체관리코드`를 상품 대표코드보다 먼저 사용한다. 같은 상품 대표코드를 공유하는 색상·옵션도 각 B코드 판매로 분리하며, 원가가 아직 확정되지 않은 정상 추천품목은 엔진 추정원가로 초안에 남겨 5-1에서 실제 1688 원가를 확인한다. 입력 현금이 적을 때는 `최근 12개월 4만원 이상 달 수 → 월평균 매출 → 상승세 → 기존 점수` 순으로 최소 발주단위를 배정하고, 현금이 늘면 같은 순서로 수량과 다음 상품을 추가하되 엔진 권장수량은 넘지 않는다.
- 정기 `매달 발주자료 미리 준비` 작업은 폐기했다. 월별 매출 기반 예산 적립과 최근 12개월 매출 판정은 계속 사용하지만, 판매 원장 준비는 발주차시 시작 때 필요 범위만 갱신한다. Product Master는 발주 계산에 필요한 최근 재고·월별 판매·최신 원가·최신 판정만 묶은 읽기 함수를 사용하며, 발주 시작은 이 읽기를 최대 70초까지 한 번 기다린 뒤 최근 72시간 내 동일 지문 스냅샷만 대체 근거로 허용한다.
- 2026-10 운영 전환 예산은 10월 발주부터 새로 시작한다. 10월 발주 가용액은 2026-09 정상매출의 50%만 적립하며, 10월 이전의 월간 시험 Draft·시험 주문은 적립 시작점이나 실제 주문 차감에 포함하지 않는다. 이후 완료월 적립액과 2026-10 이후 실제 `ORDERED` 지출만 이월 원장에 누적한다.
- 발주 메인 화면은 입고·원장 전체 상태를 자동 조회하지 않는다. 이 조회는 무거운 Product Master 원장과 발주 준비가 동시에 경쟁하지 않도록 실제 주문·입고 뒤 운영자가 `입고·원장 상태 확인`을 누를 때 실행한다. 발주 시작의 Product Master 집계형 읽기는 운영 연결 지연을 감안해 최대 70초 한 번만 시도하며, 지연되면 최근 72시간 안에 저장된 지문·개수 일치 스냅샷만 기준정보로 재사용한다. 같은 준비 단계의 시간초과가 2회 연속이면 브라우저 자동 반복을 멈추고, 최신 판매·클레임은 같은 시작 버튼으로 저장된 단계부터 다시 읽는다.

- Windows Commerce OS Local Agent phase 1 is merged to `main` via PR #1285.
- The agent is intended to become the permanent diagnostic/observability bridge for this Windows PC.
- Live A4 evidence identified the v0.5.15 `SEARCH_RESULT_NOT_FOUND` cause: A4 defaults to the last seven days, while its date inputs are read-only, so the old range-expansion code never included older products.
- A21 extension v0.5.17 is merged through PR #1300 and reports terminal batch failures without leaving false `RUNNING` rows. A 2026-09-30 live recovery then proved that `A21_EMPTY_RESULT` could be false: GOODSKEY `100091` returned 4 rows manually while the content script had treated a missing count marker after 500 ms as zero. The v0.5.18 continuation submits the search form directly and waits for an authoritative `총 조회수` marker before any empty-result decision. After deploy/reload, recover status first and request fresh action-time confirmation before a new scoped resend.
- Product Master / B-code / warehouse reconciliation now has a dedicated persistent handoff. Its first live continuation check is the AAA030 멀티탭 트레이 / AAA038 실리콘 악력볼 Product Master and warehouse-map sync after the 2026-09-28 physical correction.

### Shopling stock-state HF69 handoff (2026-11-05)

- `goodsKey` 개수는 쪼개기 상품 판정 근거가 아니다. 한 B코드는 판매 채널별로 여러 goodsKey를 정상적으로 가질 수 있다. 품절·판매중 전환은 Product Master의 논리 상품형태와 **각 goodsKey의 실제 옵션 수**를 조합해 개별 판정한다.
- 논리 `OPTION`인데 해당 goodsKey의 실제 옵션이 1개인 과거 쪼개기 등록은 정확한 옵션상태와 상품 판매상태를 Shopling API로 모두 변경·재조회하고 수량 불변을 확인한 뒤 A21 `상품판매상태송신`을 사용한다. 실제 옵션이 2개 이상이면 정확한 옵션상태만 API로 변경·재조회한 뒤 A21 `옵션송신`을 사용한다. 논리 `SINGLE`은 기존 상품 판매상태 경로를 유지한다. 같은 B코드 안에서도 goodsKey별 경로가 섞일 수 있다.
- A21 브라우저 단계는 goodsKey를 한 번에 하나씩 직렬 처리한다. 옵션송신 화면에서는 과거 운영에서 성공했던 방식대로 실제 보이는 상단 `옵션송신` 라디오를 화면 순서로 먼저 클릭하고, 하단 옵션 전용 `선택`을 클릭한다. 내부 name/value 선택은 보조 fallback이다.
- HF69 패키지는 `v0.6.32`, 다운로드 경로는 `/api/shopling-stock-state-sync/download-hf69`였으며 아래 HF70으로 대체됐다. HF69의 goodsKey별 실제 옵션 수 분기와 API 상태·수량 readback 계약은 HF70에서도 그대로 유지한다.
- 아직 실 Shopling 상태 변경 카나리는 하지 않았다. 다음 안전 단계는 새 확장을 설치한 뒤 1옵션 쪼개기 1건과 다옵션 1건을 각각 실행해 API 상태·수량 readback, 선택된 A21 전송 종류, Commerce OS 접수 완료를 확인하는 것이다. 마켓 종결 결과는 Commerce OS 책임 범위가 아니지만 Shopling 전송 접수까지는 누락 없이 확인한다.

### Shopling stock-state HF70 correction (2026-11-05)

- HF69 실화면에서 A21 상단 `옵션송신` 라디오가 움직이지 않은 직접 원인을 재현했다. HF69는 각 라디오의 근거에 공유 상단 행 전체 문구를 포함했고, 그 행에는 `일반내용수정 / 상품판매상태송신 / 옵션송신`이 모두 들어 있었다. 따라서 세 라디오가 모두 옵션 후보가 된 뒤 화면상 맨 왼쪽 `일반내용수정`을 다시 선택했고, MAIN world 재검증도 같은 공유 행을 읽어 잘못 통과할 수 있었다.
- HF70은 라디오 자체의 정확한 label·cell·직접 parent만 근거로 사용한다. `옵션송신`이라는 문구와 라디오가 정확히 1:1인 후보가 하나일 때만 선택하며, 공유 행은 isolated world와 MAIN world 양쪽에서 근거로 사용하지 않는다.
- 현재 실행이 열기 전부터 존재한 동일 주소의 A21 팝업도 이번 팝업으로 오인할 수 있었다. HF70은 클릭 직전 팝업 ID 목록을 저장하고, 그 목록에 없으며 현재 전용 A21 목록 탭을 정확한 `openerTabId`로 가진 새 팝업만 작업 소유자로 인정한다. 옵션·단품 경로 모두 같은 규칙을 사용한다.
- goodsKey는 채널별로 여러 개가 정상이며 계속 한 개씩 직렬 처리한다. 이 직렬화는 느림의 원인이 아니라 한 goodsKey의 팝업·전송 결과가 다음 goodsKey와 섞이지 않게 하는 안전장치다. 쪼개기 판정과 전송 종류는 HF69의 goodsKey별 실제 옵션 수 규칙을 그대로 유지한다.
- 수정 패키지는 HF70 `v0.6.33`, 다운로드 경로는 `/api/shopling-stock-state-sync/download-hf70`이다. CI 고정 범위 166/166, TypeScript, 변경 파일 ESLint, Webpack 프로덕션 빌드와 124/124 정적 페이지 생성이 통과했다. 로컬 검증·실제 ZIP은 모두 207,394 byte였고 manifest `0.6.33`, service worker `background-v090.js`, ZIP SHA-256 `3e2cca4f8b2bbdcebebfb8912c8c00c53c14df04a255d0d7cce38dfbfc4fcbe0`를 확인했다. 실 Shopling 변경 카나리는 아직 실행하지 않았으며, 배포·설치 뒤 다옵션 1건에서 상단 `옵션송신`과 하단 옵션 전용 `선택`이 실제로 선택되고 Shopling 처리중/결과 화면이 시작되는지 확인해야 한다.

### Shopling stock-state HF71 correction (2026-11-05)

- HF70 실운영 카나리는 API 상태·수량 readback과 A21 상품코드 검색 뒤 상단 `옵션송신` 라디오 후보를 0개로 판단해 접수 전에 멈췄다. 공유 행 오인식을 막기 위해 같은 셀 문구만 허용했지만 현재 Shopling의 보이는 문구는 라디오의 인접 형제 또는 중첩 셀에 있어 실제 컨트롤을 놓친 것이 직접 원인이다.
- HF71은 정확한 인접 라벨을 먼저 사용하고, 없을 때만 최상단에 같은 높이로 놓인 정확히 3개 모드 라디오의 화면 순서를 검증해 오른쪽 라디오를 `옵션송신`으로 선택한다. 2개뿐이거나 중복 정확 라벨·모호한 배치이면 전송하지 않는다. isolated world 선택 뒤 MAIN world도 같은 규칙으로 다시 확인한다.
- 실패 시 최대 12개 라디오의 제한된 진단을 남긴다. HF69의 goodsKey별 실제 옵션 수 분기와 API 상태·수량 readback, HF70의 새 팝업 소유권, goodsKey 1개씩 직렬 처리, Shopling 처리중/결과 화면 시작을 완료로 보는 책임 경계는 그대로다.
- 수정 패키지는 HF71 `v0.6.34`, 다운로드 경로는 `/api/shopling-stock-state-sync/download-hf71`이다. CI 고정 범위 168/168, HF68~HF71 표적 회귀 20/20, TypeScript, 변경 파일 ESLint, `background-v091.js` 문법 검사와 Webpack 프로덕션 빌드(124/124 정적 페이지)가 통과했다. 배포·설치 뒤 다옵션 1건에서 상단 `옵션송신`과 하단 옵션 전용 `선택`, Shopling 처리중/결과 화면 시작을 실운영 카나리로 확인해야 한다.
- 빌드된 로컬 서버의 검증 응답과 실제 ZIP은 모두 208,976 byte였고 manifest `0.6.34`, service worker `background-v091.js`, ZIP SHA-256 `3EC56EF6DB19ADFD9CFF43AB5069FB9C92CCA991C13FA6BE8DF9C6E2212D485B`를 확인했다. 실제 Shopling 변경 카나리는 아직 실행하지 않았다.

### Shopling stock-state HF72 correction (2026-11-05)

- HF71 실화면에서 빨간 `상품 수정전송` 버튼은 실제로 눌렸고 설정 팝업도 열렸다. 실패 원인은 라디오 선택이 아니라, 현재 Shopling이 새 팝업의 `openerTabId`를 비우거나 잠깐 존재했다가 닫히는 중간 창으로 기록하는 경우를 HF70의 엄격한 직접-opener 규칙이 거부한 데 있었다. 그 결과 팝업은 열렸지만 작업 배정 전에 종료되어 라디오가 움직이지 않았다.
- HF72는 클릭 직전 팝업 기준선에 없고 주소가 정확히 일치하는 새 팝업이 **정확히 1개**일 때만 소유한다. 직접 opener가 맞거나 opener가 없거나 닫힌 중간 창인 경우는 허용하되, 살아 있는 다른 탭이 opener인 팝업·기존 팝업·복수 후보는 계속 거부한다. 배정된 팝업은 이후 결과 화면까지 같은 작업 소유자로 유지한다.
- 한 B코드의 goods key는 전송 방식별로 모아 A21 검색·전송을 묶음 처리한다. `OPTION_SEND`끼리, `PRODUCT_SALE_STATUS_SEND`끼리 각각 최대 200개를 쉼표 검색해 한 번에 선택·전송하며 서로 다른 방식은 섞지 않는다. 논리 옵션의 1옵션 과거 쪼개기 상품은 계속 상품 판매상태 송신, 2옵션 이상은 옵션 송신, 논리 단품은 상품 판매상태 송신을 사용한다.
- Shopling 처리중/결과 화면 시작은 한 묶음의 접수 증거다. 모든 묶음과 200개 초과 분할 묶음이 각각 이 경계에 도달해야 B코드 전체를 완료한다. HF57/HF59의 과거 단일 묶음 완료 관찰기는 HF72 묶음 작업에서 종결 권한을 갖지 않으며, 결과가 많아 묶음 크기를 줄인 재시도는 같은 묶음 안에서 축소값을 유지한다. 마켓별 최종 종결은 기다리지 않는다.
- 각 묶음 직전의 결과창 ID 기준선을 저장하며, 이전 묶음에서 남은 결과창과 이미 접수 완료로 기록한 처리창이 나중에 결과 URL로 바뀐 경우는 다음 묶음의 접수 증거로 인정하지 않는다. 현재 묶음 이후에 현재 팝업에서 열린 새 처리중/결과 화면만 수용한다.
- 첫 묶음 접수 뒤 Shopling 처리창이 `goods_mallMdfy_trsmt.phtml`에 계속 남아 있어도 닫지 않는다. 방금 접수 증거와 현재 claim 기록이 모두 가리키는 정확한 팝업 ID만 `접수 완료 창`으로 저장하고, 다음 묶음 사전검사에서 그 ID만 제외한다. 기록되지 않은 처리창·다른 작업창은 기존처럼 fail-closed이므로 과거 처리창 때문에 다음 묶음이 막히지 않으면서도 임의 창을 건너뛰지 않는다.
- 수정 패키지는 HF72 `v0.6.35`, 다운로드 경로는 `/api/shopling-stock-state-sync/download-hf72`다. HF72+계획기 표적 회귀 17/17, 최근 HF57~HF72 영향 범위 74/74, TypeScript, 변경 파일 ESLint, `background-v092.js` 문법 검사와 프로덕션 빌드가 통과했다. 최신 Vercel 미리보기의 실제 검증 API는 200을 반환했고 ZIP 214,396 byte, background SHA-256 `6fb3d33f623b966ad37dc3c4e4c013014d9815c8a429b8a1f4851e998e05c51a`, 실행 중인 HF58 사전검사 패치 SHA-256 `fc15b04820f4e35b338dcae63437a613961240aa339ab1ef0066a762b5bbba11`, HF25 단일결과 감시기 차단 패치 SHA-256 `07b9726b488ec0cdecff286c582d6503cc862551a2081a76b703e574bc0f6005`, 과거 결과이동 관찰기 SHA-256 `7bc31138d4f2e8461ee29e5ac3c1c1ec97cf72f2786397294ed838e7ed68be7a`, 과거 처리화면 관찰기 SHA-256 `2b613329a0b24772aa73e462ef4a43e41d77fa59ad10cdffe07b9c21278e05cf`, 현재 결과 관찰기 SHA-256 `22f28d9a7f68ae5b8ba3054e2b335e028f16a2316d50c7808690b2170fa16d8c`를 반환했다. 실제 Shopling 변경 카나리는 운영 배포·설치 뒤 사용자가 실행한다.

### Shopling stock-state HF73 correction (2026-11-05)

- HF72 실화면에서는 goods key 14개 묶음 검색과 설정 팝업 소유까지 성공했지만, 팝업이 계속 `일반내용수정`을 선택한 채 멈췄다. 확장프로그램 영역에서 실행한 첫 라디오 클릭이 구형 Shopling 본체 화면 상태에 남지 않았고, MAIN world는 선택을 직접 수행하지 않은 채 결과만 검사한 것이 직접 원인이다.
- HF73은 팝업 안에서 상단 `옵션송신`과 하단 옵션 전용 `선택`을 각각 정확히 하나로 먼저 표식한다. 그 뒤 Shopling MAIN world에서 두 실제 radio input을 순서대로 직접 클릭하고 `input`·`change` 이벤트를 발생시킨 다음, 두 input의 `checked` 상태를 다시 읽는다. 하나라도 모호하거나 파란 선택 상태가 확인되지 않으면 빨간 전송 버튼을 누르지 않는다.
- HF72의 전송 방식별 goods key 최대 200개 묶음, 묶음당 A21 검색·전송 1회, 실제 옵션 1개 쪼개기 상품의 상품상태 송신, API 상태·수량 readback, Shopling 처리중/결과 화면 시작을 책임 완료로 보는 경계는 그대로 유지한다.
- 수정 패키지는 HF73 `v0.6.36`, 다운로드 경로는 `/api/shopling-stock-state-sync/download-hf73`다. 관련 회귀 95/95, TypeScript, 변경 파일 ESLint, 프로덕션 빌드와 124/124 정적 페이지 생성이 통과했다. 로컬 검증 API와 실제 ZIP은 215,645 byte였고 content SHA-256 `f21510419488692655872fbd309cff0e1d977cc36c79e7d27fcb355ec138d3dc`, MAIN world SHA-256 `126ee8f3c415256eabc436ad9d17f44d93e5267c69e969a33acb6e03f0e79f9b`를 확인했다. 실 Shopling 변경은 운영 배포·설치 뒤 다옵션 1건 카나리에서 확인한다.

### Shopling stock-state HF74 correction (2026-11-06)

- HF73 실화면에서 A21 goods key 검색은 계속 반복됐지만 목록의 빨간 `상품 수정전송`은 눌리지 않았다. 직접 원인은 HF72가 만든 묶음을 구형 HF53/HF56 어댑터가 다시 현재 goods key 1개로 축소했고, 목록 작업기가 격리된 content-script world에서 첫 후보에 `.click()`만 호출한 것이다. 그래서 최대 200개 묶음 계약과 가격수정에서 검증된 실제 화면 클릭 방식이 모두 우회됐다.
- HF74는 같은 전송 방식의 호환 goods key를 최대 200개까지 한 `A21_LIST_ASSIGNMENT`에 넣고, 전체 묶음을 현재 배치로 저장한다. 각 묶음에 API가 확정한 `OPTION`/`SINGLE` 소유권을 함께 전달하고, 전송 직전 기존 Shopling 결과 탭 ID를 한 번 기록해 이번 결과만 인정한다. 목록의 정확한 빨간 수정전송 후보는 하나만 DOM 토큰으로 표식하고, 가격수정과 같은 Shopling MAIN world 이벤트 브리지에서 실제 `mousedown`·`mouseup`·`click`을 발생시킨다. 후보가 없거나 복수이면 전송하지 않는다.
- 묶음당 A21 검색·수정전송은 한 번만 수행한다. 팝업의 옵션/상품상태 분기, 실제 옵션 1개 쪼개기 상품의 상품상태 송신, API 상태·수량 readback, Shopling 처리중/결과 화면 시작을 Commerce OS 완료로 보는 책임 경계는 그대로 유지한다.
- 수정 패키지는 HF74 `v0.6.37`, 다운로드 경로는 `/api/shopling-stock-state-sync/download-hf74`다. HF48/HF49/HF72/HF74·계획기 영향 회귀 21/21과 전체 stock-state CI 회귀 186/186, TypeScript, 변경 파일 ESLint, `background-v093.js` 문법 검사와 Webpack 프로덕션 빌드(124/124 정적 페이지)가 통과했다. 로컬 프로덕션 검증 API는 묶음당 최대 200개 단일 배정·OPTION/SINGLE 소유권·전송 전 결과 탭 기준점·MAIN world 목록 버튼 클릭·묶음당 팝업 제출 1회를 반환했다. 실제 ZIP은 228,050 byte, ZIP SHA-256 `9ed9430d01ef8719c2b4618f7854e996b67a1efda37450c39ceb15075e2ac314`, background SHA-256 `2cc34cebccc58c6a4fdc53ee9b15a2faa9866c3d79be436c807e811780f0e478`, canonical list SHA-256 `61d30810404fcaef4d881e07195c9422a3c887492b58b4bcbb20ec0a10ff84eb`다. 실제 Shopling 변경은 운영 배포·설치 뒤 한 B코드 카나리에서 확인한다.

## Handoff discipline

After any major subsystem change, update the relevant persistent context instead of leaving the key decision only in chat.

At minimum record:

- what behavior is now authoritative
- what evidence proved it
- current version/PR if relevant
- unresolved blocker
- next safe action
- any owner decision still required

The goal is that a new Codex session can start from repository context and continue without a separate ChatGPT reconstruction.

### 샵플링 카드 동시 전송

재고 직접 입력·피킹 품절, 운영 재전송, 입고 판매중, 월 가격·옵션 전송과 SEO 마켓전송은 같은 서버 대기열을 사용한다. 실행 순서는 `shoplingCardQueue`의 FIFO와 원장 버전 비교로 정한다. 재고는 B코드 하나씩 원래 실행 ID·옵션 상태·종료 영수증과 확장 유휴 상태를 확인한다. 탭을 닫아도 이미 시작한 건의 전송권을 시간 경과만으로 해제하지 않는다. 두 브라우저 프로필·세 카드·탭 종료·다른 작업 영수증을 함께 검증하는 명령은 `node scripts/shopling-card-queue-browser-check.mjs`이다.

6단계의 **대기 원장 전체 대조·완료 기록 연결**은 입고 차시의 대기 상품코드를 모두 포함한다. 먼저 처리한 코드의 다른 마켓 계정도 대조한다. 확인된 구매가·상품·옵션의 계정과 정책 근거를 차시별로 기록하고, 확정된 미처리 계정만 기존 송신 버튼에 연결한다. 원래 접수 성공만 있는 계정은 실제 반영으로 세지 않는다. 미확인, 미연결, 진행 중인 송신이 남으면 자금 마감을 보류하며 조회·기록은 실제 송신을 시작하지 않는다. 회귀 검사는 monthly-price-remaining-accounts.test.mjs 및 receipt-remaining-browser-check.mjs에 있다.

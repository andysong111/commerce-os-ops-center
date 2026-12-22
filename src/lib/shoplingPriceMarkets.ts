// Includes price-only markets that do not support automatic category registration.
export const PRICE_POLICY_MALLS = [
  ["SMALL_00001", "옥션", "기본 판매가 그대로"], ["SMALL_00002", "지마켓", "기본 판매가 그대로"], ["SMALL_00003", "11번가", "기본 판매가 그대로"], ["SMALL_00004", "스마트스토어", "기본 판매가 그대로"],
  ["SMALL_00005", "GS SHOP", "기본 판매가 그대로"], ["SMALL_00012", "쿠팡", "기본 판매가 그대로"], ["SMALL_00014", "카페24(1.9)", "판매가 × 0.97 후 10원 단위 올림"], ["SMALL_00019", "신세계몰(SSG)", "기본 판매가 그대로"],
  ["SMALL_00069", "도매꾹", "기본 판매가 그대로"], ["SMALL_00071", "도매창고", "판매가 + 500원"], ["SMALL_00101", "카카오톡 스토어", "기본 판매가 그대로"], ["SMALL_00107", "오너클랜", "기본 판매가 그대로"],
  ["SMALL_00112", "에이블리", "판매가 + 3,000원"], ["SMALL_00116", "셀파", "기본 판매가 그대로"], ["SMALL_00130", "롯데ON", "기본 판매가 그대로"], ["SMALL_00165", "셀링콕", "기본 판매가 그대로"],
  ["SMALL_00168", "인큐텐", "기본 판매가 그대로"], ["SMALL_00177", "온채널", "기본 판매가 그대로"],
  ["SMALL_00179", "투비즈온", "기본 판매가 그대로"], ["SMALL_00180", "도매아토즈", "기본 판매가 그대로"], ["SMALL_00186", "AliExpress", "기본 판매가 그대로"],
  ["SMALL_00188", "셀리어스", "기본 판매가 그대로"], ["SMALL_00190", "도매의신", "기본 판매가 그대로"], ["SMALL_00191", "TEMU", "기본 판매가 그대로"], ["SMALL_00194", "토스쇼핑", "기본 판매가 그대로"],
] as const;
export const SHOPLING_PRICE_MODIFY_MALL_COUNT = PRICE_POLICY_MALLS.length;
export const SHOPLING_PRICE_MODIFY_ALLOWED_MALLS = PRICE_POLICY_MALLS.map(
  ([key, name]) => [key, name] as const,
);

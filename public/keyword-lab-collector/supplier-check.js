(async () => {
  const result = await chrome.runtime.sendMessage({ type: "COMMERCE_OS_INSPECT_ACTIVE_SELLER" }).catch(() => null);
  const status = document.getElementById("status");
  if (result?.status === "not-product") { status.textContent = "1688 상품 상세페이지에서 열어 주세요."; return; }
  status.textContent = result?.status === "shop" ? "판매자 카드에서 상점 주소를 확인했습니다." :
    result?.status === "name" ? "판매자명이 보이며 상점 주소는 미확인입니다." : "현재 화면에서 판매자 카드를 확인할 수 없습니다.";
  if (!result?.offerId) return;
  document.getElementById("offer").textContent = result.offerId;
  document.getElementById("name").textContent = result.name || "미확인";
  document.getElementById("shop").textContent = result.shop || "미확인";
  document.querySelector("dl").hidden = false;
})();

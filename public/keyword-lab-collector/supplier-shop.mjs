// Named 1688 stores share the parent domain with platform services.
const services = new Set(("www m detail offer item s search p login passport auth account member my work " +
  "buyer seller supplier trade trading order orders cart pay payment cashier bank refund logistics " +
  "help service support kf im message wangwang app api open gw h5 alimarket market marketing sale " +
  "air act activity promotion ad ads cbu data cloud cdn img image static res live video " +
  "company winport shop mobile page industrial business global crossborder distribution sourcing " +
  "show zhaohuo huo factory 1688").split(/\s+/));

export function sellerStoreHost(url) {
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.port) return "";
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (/^shop\d+\.1688\.com$/.test(host)) return host;
  const label = host.match(/^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)\.1688\.com$/)?.[1];
  if (!label || !/[a-z]/.test(label) || label.startsWith("xn--") || services.has(label)) return "";
  return /^\/(?:page\/(?:offerlist(?:_\d+)?|index|contactinfo|companyinfo|creditdetail)\.html?)?\/?$/i.test(url.pathname) ? host : "";
}

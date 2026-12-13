/** CloudBase is a separate document; its network allowance never reaches the original app. */
export function soulmateDocumentPolicy(
  pathname: string,
  policy: string | null,
  env: string | undefined,
  region = "ap-shanghai",
): string | null {
  if (
    !policy ||
    ![
      "/soulmate",
      "/soulmate/",
      "/soulmate/index.html",
      "/admin/soulmate/",
      "/admin/soulmate/index.html",
    ].includes(pathname)
  )
    return policy;
  if (!env) return policy;
  if (!/^[a-z0-9][a-z0-9-]{2,99}$/.test(env) || !/^[a-z]+(?:-[a-z0-9]+)+$/.test(region))
    throw new Error("Invalid Soulmate CloudBase environment or region");
  const origins = [
    `https://${env}.api.tcloudbasegateway.com`,
    `https://${env}.${region}.tcb-api.tencentcloudapi.com`,
  ];
  return policy
    .split("; ")
    .map((directive) =>
      directive.startsWith("connect-src ") ? `${directive} ${origins.join(" ")}` : directive,
    )
    .join("; ");
}

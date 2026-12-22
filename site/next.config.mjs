/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "export", // 정적 export → Cloudflare Pages에 out/ 그대로 배포
  trailingSlash: true,
};

export default nextConfig;

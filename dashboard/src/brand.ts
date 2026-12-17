// 회사 로고: src/brand/logo.(png|svg|webp|jpg) 가 있으면 빌드에 넣음 (공개 저장소에는 넣지 않음 → .gitignore)
// 파일이 없으면 기본 번개 아이콘을 씀
const files = import.meta.glob("./brand/logo.{png,svg,webp,jpg}", { eager: true, query: "?inline", import: "default" }) as Record<string, string>;
export const LOGO: string | undefined = Object.values(files)[0];

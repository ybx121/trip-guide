export const mapProviders = ['naver', 'kakao', 'google', 'apple'] as const;
type MapProvider = typeof mapProviders[number];

export function mapLinks(map: MapProvider, query: string) {
  const q = encodeURIComponent(query);
  switch (map) {
    case 'naver': return { native: `nmap://search?query=${q}&appname=trip-guide`, web: `https://map.naver.com/p/search/${q}` };
    case 'kakao': return { native: `kakaomap://search?q=${q}`, web: `https://map.kakao.com/?q=${q}` };
    case 'apple': return { native: `maps://?q=${q}`, web: `https://maps.apple.com/?q=${q}` };
    case 'google': return { web: `https://www.google.com/maps/search/?api=1&query=${q}` };
  }
}

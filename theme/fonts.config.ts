const adobe = 'https://raw.githubusercontent.com/adobe-fonts/source-han-serif/2.003R';
const lxgw = 'https://github.com/lxgw/LxgwWenKai/releases/download/v1.520';

export const sources = [
  { name: 'song-regular', url: `${adobe}/OTF/SimplifiedChinese/SourceHanSerifSC-Regular.otf`, rename: true },
  { name: 'song-bold', url: `${adobe}/OTF/SimplifiedChinese/SourceHanSerifSC-Bold.otf`, rename: true },
  { name: 'kai-regular', url: `${lxgw}/LXGWWenKai-Regular.ttf` },
  { name: 'kai-bold', url: `${lxgw}/LXGWWenKai-Medium.ttf` },
];

export const licenses = {
  'song-OFL.txt': `${adobe}/LICENSE.txt`,
  'kai-OFL.txt': 'https://raw.githubusercontent.com/lxgw/LxgwWenKai/v1.520/OFL.txt',
};

const crypto = require('crypto');

const PLATFORMS = [
  { id: 'youtube', name: 'YouTube', url: 'https://www.youtube.com', color: '#FF0000', short: 'YT' },
  { id: 'facebook', name: 'Facebook', url: 'https://www.facebook.com', color: '#1877F2', short: 'f' },
  { id: 'instagram', name: 'Instagram', url: 'https://www.instagram.com', color: '#E4405F', short: 'IG' },
  { id: 'gmail', name: 'Gmail', url: 'https://mail.google.com', color: '#EA4335', short: 'M' },
  { id: 'google', name: 'Google', url: 'https://www.google.com', color: '#4285F4', short: 'G' },
  { id: 'pinterest', name: 'Pinterest', url: 'https://www.pinterest.com', color: '#BD081C', short: 'P' },
  { id: 'tiktok', name: 'TikTok', url: 'https://www.tiktok.com', color: '#010101', short: 'TT' },
  { id: 'x', name: 'X / Twitter', url: 'https://x.com', color: '#111111', short: 'X' },
  { id: 'linkedin', name: 'LinkedIn', url: 'https://www.linkedin.com', color: '#0A66C2', short: 'in' },
  { id: 'snapchat', name: 'Snapchat', url: 'https://www.snapchat.com', color: '#FFFC00', short: 'SC', darkText: true },
  { id: 'reddit', name: 'Reddit', url: 'https://www.reddit.com', color: '#FF4500', short: 'R' },
  { id: 'threads', name: 'Threads', url: 'https://www.threads.net', color: '#101010', short: '@' },
  { id: 'telegram', name: 'Telegram', url: 'https://web.telegram.org', color: '#26A5E4', short: 'TG' },
  { id: 'whatsapp', name: 'WhatsApp', url: 'https://web.whatsapp.com', color: '#25D366', short: 'WA' },
  { id: 'discord', name: 'Discord', url: 'https://discord.com', color: '#5865F2', short: 'DC' },
  { id: 'twitch', name: 'Twitch', url: 'https://www.twitch.tv', color: '#9146FF', short: 'TW' },
  { id: 'quora', name: 'Quora', url: 'https://www.quora.com', color: '#B92B27', short: 'Q' },
  { id: 'tumblr', name: 'Tumblr', url: 'https://www.tumblr.com', color: '#35465C', short: 't' },
  { id: 'medium', name: 'Medium', url: 'https://medium.com', color: '#12100E', short: 'Me' },
  { id: 'bluesky', name: 'Bluesky', url: 'https://bsky.app', color: '#0285FF', short: 'BS' },
  { id: 'vimeo', name: 'Vimeo', url: 'https://vimeo.com', color: '#1AB7EA', short: 'V' },
  { id: 'soundcloud', name: 'SoundCloud', url: 'https://soundcloud.com', color: '#FF5500', short: 'SC' },
  { id: 'rumble', name: 'Rumble', url: 'https://rumble.com', color: '#85C742', short: 'RB' },
  { id: 'kick', name: 'Kick', url: 'https://kick.com', color: '#53FC18', short: 'K', darkText: true },
  { id: 'spotify', name: 'Spotify', url: 'https://open.spotify.com', color: '#1DB954', short: 'SP' },
  { id: 'amazon', name: 'Amazon', url: 'https://www.amazon.com', color: '#FF9900', short: 'a', darkText: true },
  { id: 'ebay', name: 'eBay', url: 'https://www.ebay.com', color: '#E53238', short: 'eb' },
  { id: 'etsy', name: 'Etsy', url: 'https://www.etsy.com', color: '#F1641E', short: 'E' },
  { id: 'shopify', name: 'Shopify', url: 'https://www.shopify.com', color: '#7AB55C', short: 'S' },
  { id: 'aliexpress', name: 'AliExpress', url: 'https://www.aliexpress.com', color: '#FF4747', short: 'AE' },
  { id: 'paypal', name: 'PayPal', url: 'https://www.paypal.com', color: '#003087', short: 'PP' },
  { id: 'fiverr', name: 'Fiverr', url: 'https://www.fiverr.com', color: '#1DBF73', short: 'fi' },
  { id: 'upwork', name: 'Upwork', url: 'https://www.upwork.com', color: '#14A800', short: 'Up' },
  { id: 'outlook', name: 'Outlook', url: 'https://outlook.live.com', color: '#0078D4', short: 'O' },
  { id: 'yahoo', name: 'Yahoo', url: 'https://mail.yahoo.com', color: '#6001D2', short: 'Y!' },
  { id: 'wordpress', name: 'WordPress', url: 'https://wordpress.com', color: '#21759B', short: 'W' },
  { id: 'github', name: 'GitHub', url: 'https://github.com', color: '#24292E', short: 'GH' }
];

const OS_PRESETS = {
  windows11: {
    label: 'Windows 11',
    platform: 'Win32',
    uaPlatform: 'Windows',
    uaPlatformVersion: '15.0.0',
    mobile: false,
    maxTouchPoints: 0,
    chromeVersions: ['133.0.0.0', '134.0.0.0', '135.0.0.0', '136.0.0.0'],
    resolutions: [
      { width: 1920, height: 1080, dpr: 1 },
      { width: 2560, height: 1440, dpr: 1 },
      { width: 1536, height: 864, dpr: 1.25 },
      { width: 1366, height: 768, dpr: 1 },
      { width: 1680, height: 1050, dpr: 1 }
    ],
    gpus: [
      { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
      { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
      { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 770 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
      { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon RX 6700 XT Direct3D11 vs_5_0 ps_5_0, D3D11)' }
    ],
    devices: [
      {
        id: 'win11_i7_13700k_rtx4070',
        label: 'Desktop — Intel Core i7-13700K · RTX 4070 · 32GB',
        cpu: 'Intel Core i7-13700K',
        cores: 16,
        memory: 32,
        gpu: { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
        resolution: { width: 2560, height: 1440, dpr: 1 }
      },
      {
        id: 'win11_i5_12400f_rtx3060',
        label: 'Desktop — Intel Core i5-12400F · RTX 3060 · 16GB',
        cpu: 'Intel Core i5-12400F',
        cores: 12,
        memory: 16,
        gpu: { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
        resolution: { width: 1920, height: 1080, dpr: 1 }
      },
      {
        id: 'win11_ryzen7_rx6700xt',
        label: 'Desktop — AMD Ryzen 7 7800X3D · RX 6700 XT · 32GB',
        cpu: 'AMD Ryzen 7 7800X3D',
        cores: 16,
        memory: 32,
        gpu: { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon RX 6700 XT Direct3D11 vs_5_0 ps_5_0, D3D11)' },
        resolution: { width: 2560, height: 1440, dpr: 1 }
      },
      {
        id: 'win11_dell_xps15_rtx4060',
        label: 'Dell XPS 15 — Intel i7-13700H · RTX 4060 · 16GB',
        cpu: 'Intel Core i7-13700H',
        cores: 16,
        memory: 16,
        gpu: { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4060 Laptop GPU Direct3D11 vs_5_0 ps_5_0, D3D11)' },
        resolution: { width: 1536, height: 864, dpr: 1.25 }
      },
      {
        id: 'win11_thinkpad_t14_uhd770',
        label: 'Lenovo ThinkPad T14 — Intel i5-1340P · UHD 770 · 16GB',
        cpu: 'Intel Core i5-1340P',
        cores: 12,
        memory: 16,
        gpu: { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) UHD Graphics 770 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
        resolution: { width: 1920, height: 1080, dpr: 1.25 }
      }
    ],
    cpuCores: [4, 6, 8, 12, 16],
    memories: [8, 16, 32],
    fonts: ['Arial', 'Arial Black', 'Bahnschrift', 'Calibri', 'Cambria', 'Cambria Math', 'Consolas', 'Courier New', 'Georgia', 'Impact', 'Lucida Console', 'Microsoft Sans Serif', 'Segoe UI', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana']
  },
  windows10: {
    label: 'Windows 10',
    platform: 'Win32',
    uaPlatform: 'Windows',
    uaPlatformVersion: '10.0.0',
    mobile: false,
    maxTouchPoints: 0,
    chromeVersions: ['133.0.0.0', '134.0.0.0', '135.0.0.0'],
    resolutions: [
      { width: 1920, height: 1080, dpr: 1 },
      { width: 1366, height: 768, dpr: 1 },
      { width: 1440, height: 900, dpr: 1 }
    ],
    gpus: [
      { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1060 6GB Direct3D11 vs_5_0 ps_5_0, D3D11)' },
      { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
      { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) HD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)' }
    ],
    devices: [
      {
        id: 'win10_i7_6th_rtx3060',
        label: 'Desktop — Intel i7 6th Gen (6700K) · RTX 3060 · 16GB',
        cpu: 'Intel Core i7-6700K',
        cores: 8,
        memory: 16,
        gpu: { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
        resolution: { width: 1920, height: 1080, dpr: 1 }
      },
      {
        id: 'win10_i7_6th_gtx1060',
        label: 'Desktop — Intel i7 6th Gen (6700) · GTX 1060 6GB · 16GB',
        cpu: 'Intel Core i7-6700',
        cores: 8,
        memory: 16,
        gpu: { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1060 6GB Direct3D11 vs_5_0 ps_5_0, D3D11)' },
        resolution: { width: 1920, height: 1080, dpr: 1 }
      },
      {
        id: 'win10_i5_9400f_gtx1660s',
        label: 'Desktop — Intel i5-9400F · GTX 1660 SUPER · 16GB',
        cpu: 'Intel Core i5-9400F',
        cores: 6,
        memory: 16,
        gpu: { vendor: 'Google Inc. (NVIDIA)', renderer: 'ANGLE (NVIDIA, NVIDIA GeForce GTX 1660 SUPER Direct3D11 vs_5_0 ps_5_0, D3D11)' },
        resolution: { width: 1920, height: 1080, dpr: 1 }
      },
      {
        id: 'win10_hp_840g5_hd630',
        label: 'HP EliteBook 840 G5 — Intel i5-8350U · HD 630 · 8GB',
        cpu: 'Intel Core i5-8350U',
        cores: 8,
        memory: 8,
        gpu: { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Intel(R) HD Graphics 630 Direct3D11 vs_5_0 ps_5_0, D3D11)' },
        resolution: { width: 1366, height: 768, dpr: 1 }
      }
    ],
    cpuCores: [4, 6, 8],
    memories: [8, 16],
    fonts: ['Arial', 'Calibri', 'Cambria', 'Consolas', 'Courier New', 'Georgia', 'Lucida Console', 'Microsoft Sans Serif', 'Segoe UI', 'Tahoma', 'Times New Roman', 'Trebuchet MS', 'Verdana']
  },
  macos_arm: {
    label: 'macOS Apple Silicon',
    platform: 'MacIntel',
    uaPlatform: 'macOS',
    uaPlatformVersion: '14.6.0',
    mobile: false,
    maxTouchPoints: 0,
    chromeVersions: ['133.0.0.0', '134.0.0.0', '135.0.0.0', '136.0.0.0'],
    resolutions: [
      { width: 1440, height: 900, dpr: 2 },
      { width: 1512, height: 982, dpr: 2 },
      { width: 1728, height: 1117, dpr: 2 }
    ],
    gpus: [
      { vendor: 'Google Inc. (Apple)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)' },
      { vendor: 'Google Inc. (Apple)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)' },
      { vendor: 'Google Inc. (Apple)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3, Unspecified Version)' }
    ],
    devices: [
      {
        id: 'mac_air_m1',
        label: 'MacBook Air M1 (8-Core) · 8GB',
        cpu: 'Apple M1',
        cores: 8,
        memory: 8,
        gpu: { vendor: 'Google Inc. (Apple)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M1, Unspecified Version)' },
        resolution: { width: 1440, height: 900, dpr: 2 }
      },
      {
        id: 'mac_pro_m2',
        label: 'MacBook Pro 14" M2 Pro · 16GB',
        cpu: 'Apple M2 Pro',
        cores: 10,
        memory: 16,
        gpu: { vendor: 'Google Inc. (Apple)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2 Pro, Unspecified Version)' },
        resolution: { width: 1512, height: 982, dpr: 2 }
      },
      {
        id: 'mac_pro_m3',
        label: 'MacBook Pro 16" M3 Max · 32GB',
        cpu: 'Apple M3 Max',
        cores: 12,
        memory: 32,
        gpu: { vendor: 'Google Inc. (Apple)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M3 Max, Unspecified Version)' },
        resolution: { width: 1728, height: 1117, dpr: 2 }
      },
      {
        id: 'mac_mini_m2',
        label: 'Mac mini M2 · Studio Display · 16GB',
        cpu: 'Apple M2',
        cores: 8,
        memory: 16,
        gpu: { vendor: 'Google Inc. (Apple)', renderer: 'ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)' },
        resolution: { width: 2560, height: 1440, dpr: 2 }
      }
    ],
    cpuCores: [8, 10, 12],
    memories: [8, 16, 24, 32],
    fonts: ['Arial', 'Avenir', 'Courier New', 'Georgia', 'Helvetica', 'Helvetica Neue', 'Menlo', 'Monaco', 'SF Pro Text', 'Times New Roman']
  },
  macos_intel: {
    label: 'macOS Intel',
    platform: 'MacIntel',
    uaPlatform: 'macOS',
    uaPlatformVersion: '13.6.0',
    mobile: false,
    maxTouchPoints: 0,
    chromeVersions: ['133.0.0.0', '134.0.0.0', '135.0.0.0'],
    resolutions: [
      { width: 1440, height: 900, dpr: 2 },
      { width: 1680, height: 1050, dpr: 2 }
    ],
    gpus: [
      { vendor: 'Google Inc. (Intel Inc.)', renderer: 'ANGLE (Intel Inc., Intel(R) Iris(TM) Plus Graphics 655, OpenGL 4.1)' },
      { vendor: 'Google Inc. (ATI Technologies Inc.)', renderer: 'ANGLE (ATI Technologies Inc., AMD Radeon Pro 555X OpenGL Engine, OpenGL 4.1)' }
    ],
    devices: [
      {
        id: 'mac_intel_mbp13_i5',
        label: 'MacBook Pro 13" — Intel Core i5 · Iris Plus 655 · 8GB',
        cpu: 'Intel Core i5-8279U',
        cores: 4,
        memory: 8,
        gpu: { vendor: 'Google Inc. (Intel Inc.)', renderer: 'ANGLE (Intel Inc., Intel(R) Iris(TM) Plus Graphics 655, OpenGL 4.1)' },
        resolution: { width: 1440, height: 900, dpr: 2 }
      },
      {
        id: 'mac_intel_mbp15_i7',
        label: 'MacBook Pro 15" — Intel Core i7 · Radeon Pro 555X · 16GB',
        cpu: 'Intel Core i7-8750H',
        cores: 12,
        memory: 16,
        gpu: { vendor: 'Google Inc. (ATI Technologies Inc.)', renderer: 'ANGLE (ATI Technologies Inc., AMD Radeon Pro 555X OpenGL Engine, OpenGL 4.1)' },
        resolution: { width: 1680, height: 1050, dpr: 2 }
      },
      {
        id: 'mac_intel_imac27_i9',
        label: 'iMac 27" Retina — Intel Core i9 · Radeon Pro 580X · 32GB',
        cpu: 'Intel Core i9-9900K',
        cores: 16,
        memory: 32,
        gpu: { vendor: 'Google Inc. (ATI Technologies Inc.)', renderer: 'ANGLE (ATI Technologies Inc., AMD Radeon Pro 580X OpenGL Engine, OpenGL 4.1)' },
        resolution: { width: 2560, height: 1440, dpr: 2 }
      }
    ],
    cpuCores: [4, 8, 12],
    memories: [8, 16],
    fonts: ['Helvetica Neue', 'Arial', 'Menlo', 'Monaco', 'Georgia']
  },
  linux: {
    label: 'Linux',
    platform: 'Linux x86_64',
    uaPlatform: 'Linux',
    uaPlatformVersion: '6.8.0',
    mobile: false,
    maxTouchPoints: 0,
    chromeVersions: ['133.0.0.0', '134.0.0.0', '135.0.0.0', '136.0.0.0'],
    resolutions: [
      { width: 1920, height: 1080, dpr: 1 },
      { width: 2560, height: 1440, dpr: 1 },
      { width: 1680, height: 1050, dpr: 1 }
    ],
    gpus: [
      { vendor: 'Google Inc. (NVIDIA Corporation)', renderer: 'ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 3060/PCIe/SSE2, OpenGL 4.6.0)' },
      { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)' },
      { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon RX 6700 XT (radeonsi, navi22, LLVM 17.0.6), OpenGL 4.6)' }
    ],
    devices: [
      {
        id: 'linux_ubuntu_rtx3060',
        label: 'Ubuntu 24.04 — Intel i7-12700 · RTX 3060 · 32GB',
        cpu: 'Intel Core i7-12700',
        cores: 16,
        memory: 32,
        gpu: { vendor: 'Google Inc. (NVIDIA Corporation)', renderer: 'ANGLE (NVIDIA Corporation, NVIDIA GeForce RTX 3060/PCIe/SSE2, OpenGL 4.6.0)' },
        resolution: { width: 1920, height: 1080, dpr: 1 }
      },
      {
        id: 'linux_thinkpad_mesa',
        label: 'Ubuntu Laptop — ThinkPad X1 · Intel Mesa UHD 620 · 16GB',
        cpu: 'Intel Core i7-8650U',
        cores: 8,
        memory: 16,
        gpu: { vendor: 'Google Inc. (Intel)', renderer: 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 620 (KBL GT2), OpenGL 4.6)' },
        resolution: { width: 1920, height: 1080, dpr: 1 }
      },
      {
        id: 'linux_fedora_ryzen_amd',
        label: 'Fedora 40 — AMD Ryzen 7 7700X · RX 6700 XT · 32GB',
        cpu: 'AMD Ryzen 7 7700X',
        cores: 16,
        memory: 32,
        gpu: { vendor: 'Google Inc. (AMD)', renderer: 'ANGLE (AMD, AMD Radeon RX 6700 XT (radeonsi, navi22, LLVM 17.0.6), OpenGL 4.6)' },
        resolution: { width: 2560, height: 1440, dpr: 1 }
      }
    ],
    cpuCores: [4, 8, 12, 16],
    memories: [8, 16, 32],
    fonts: ['DejaVu Sans', 'Liberation Sans', 'Noto Sans', 'Ubuntu', 'Cantarell', 'FreeSans', 'DejaVu Serif', 'DejaVu Sans Mono']
  },
  android_mobile: {
    label: 'Android Mobile',
    platform: 'Linux armv8l',
    osVersion: '14',
    uaPlatform: 'Android',
    uaPlatformVersion: '14.0.0',
    mobile: true,
    maxTouchPoints: 5,
    chromeVersions: ['133.0.0.0', '134.0.0.0', '135.0.0.0'],
    deviceModels: ['Pixel 8', 'Pixel 9 Pro', 'SM-S928B', 'OnePlus 12'],
    resolutions: [
      { width: 412, height: 915, dpr: 2.625 },
      { width: 393, height: 873, dpr: 2.75 }
    ],
    gpus: [
      { vendor: 'Qualcomm', renderer: 'Adreno (TM) 750' },
      { vendor: 'ARM', renderer: 'Mali-G715' }
    ],
    devices: [
      {
        id: 'android_pixel9_pro',
        label: 'Google Pixel 9 Pro · Tensor G4 · 12GB',
        cpu: 'Google Tensor G4',
        cores: 8,
        memory: 12,
        uaModel: 'Pixel 9 Pro',
        gpu: { vendor: 'ARM', renderer: 'Mali-G715' },
        resolution: { width: 412, height: 915, dpr: 2.75 }
      },
      {
        id: 'android_pixel8',
        label: 'Google Pixel 8 · Tensor G3 · 8GB',
        cpu: 'Google Tensor G3',
        cores: 8,
        memory: 8,
        uaModel: 'Pixel 8',
        gpu: { vendor: 'ARM', renderer: 'Mali-G715' },
        resolution: { width: 412, height: 915, dpr: 2.625 }
      },
      {
        id: 'android_s24_ultra',
        label: 'Samsung Galaxy S24 Ultra (SM-S928B) · Adreno 750 · 12GB',
        cpu: 'Snapdragon 8 Gen 3',
        cores: 8,
        memory: 12,
        uaModel: 'SM-S928B',
        gpu: { vendor: 'Qualcomm', renderer: 'Adreno (TM) 750' },
        resolution: { width: 412, height: 915, dpr: 3 }
      },
      {
        id: 'android_oneplus12',
        label: 'OnePlus 12 · Snapdragon 8 Gen 3 · Adreno 750 · 16GB',
        cpu: 'Snapdragon 8 Gen 3',
        cores: 8,
        memory: 16,
        uaModel: 'CPH2581',
        gpu: { vendor: 'Qualcomm', renderer: 'Adreno (TM) 750' },
        resolution: { width: 412, height: 915, dpr: 3 }
      }
    ],
    cpuCores: [8],
    memories: [8, 12],
    fonts: ['Roboto', 'Noto Sans', 'Droid Sans']
  }
};

const DEFAULT_TIMEZONE = 'Asia/Karachi';

const TIMEZONES = [
  { tz: 'Asia/Karachi', locale: 'en-PK', languages: ['en-PK', 'en-US', 'en'] },
  { tz: 'America/New_York', locale: 'en-US', languages: ['en-US', 'en'] },
  { tz: 'America/Chicago', locale: 'en-US', languages: ['en-US', 'en'] },
  { tz: 'America/Denver', locale: 'en-US', languages: ['en-US', 'en'] },
  { tz: 'America/Los_Angeles', locale: 'en-US', languages: ['en-US', 'en'] },
  { tz: 'America/Toronto', locale: 'en-CA', languages: ['en-CA', 'en-US', 'en'] },
  { tz: 'America/Sao_Paulo', locale: 'pt-BR', languages: ['pt-BR', 'pt', 'en'] },
  { tz: 'Europe/London', locale: 'en-GB', languages: ['en-GB', 'en'] },
  { tz: 'Europe/Berlin', locale: 'de-DE', languages: ['de-DE', 'de', 'en'] },
  { tz: 'Europe/Paris', locale: 'fr-FR', languages: ['fr-FR', 'fr', 'en'] },
  { tz: 'Europe/Amsterdam', locale: 'nl-NL', languages: ['nl-NL', 'nl', 'en'] },
  { tz: 'Europe/Madrid', locale: 'es-ES', languages: ['es-ES', 'es', 'en'] },
  { tz: 'Europe/Rome', locale: 'it-IT', languages: ['it-IT', 'it', 'en'] },
  { tz: 'Europe/Zurich', locale: 'de-CH', languages: ['de-CH', 'de', 'en'] },
  { tz: 'Europe/Warsaw', locale: 'pl-PL', languages: ['pl-PL', 'pl', 'en'] },
  { tz: 'Europe/Istanbul', locale: 'tr-TR', languages: ['tr-TR', 'tr', 'en'] },
  { tz: 'Asia/Dubai', locale: 'en-AE', languages: ['en-US', 'en', 'ar'] },
  { tz: 'Asia/Kolkata', locale: 'en-IN', languages: ['en-IN', 'en', 'hi'] },
  { tz: 'Asia/Singapore', locale: 'en-SG', languages: ['en-SG', 'en'] },
  { tz: 'Asia/Tokyo', locale: 'ja-JP', languages: ['ja-JP', 'ja', 'en'] },
  { tz: 'Asia/Seoul', locale: 'ko-KR', languages: ['ko-KR', 'ko', 'en'] },
  { tz: 'Asia/Hong_Kong', locale: 'zh-HK', languages: ['zh-HK', 'zh', 'en'] },
  { tz: 'Australia/Sydney', locale: 'en-AU', languages: ['en-AU', 'en'] }
];

const COUNTRY_LOCALES = {
  PK: { locale: 'en-PK', languages: ['en-PK', 'en-US', 'en'] },
  US: { locale: 'en-US', languages: ['en-US', 'en'] },
  GB: { locale: 'en-GB', languages: ['en-GB', 'en'] },
  CA: { locale: 'en-CA', languages: ['en-CA', 'en-US', 'en'] },
  AU: { locale: 'en-AU', languages: ['en-AU', 'en'] },
  DE: { locale: 'de-DE', languages: ['de-DE', 'de', 'en'] },
  FR: { locale: 'fr-FR', languages: ['fr-FR', 'fr', 'en'] },
  NL: { locale: 'nl-NL', languages: ['nl-NL', 'nl', 'en'] },
  ES: { locale: 'es-ES', languages: ['es-ES', 'es', 'en'] },
  IT: { locale: 'it-IT', languages: ['it-IT', 'it', 'en'] },
  CH: { locale: 'de-CH', languages: ['de-CH', 'de', 'en'] },
  PL: { locale: 'pl-PL', languages: ['pl-PL', 'pl', 'en'] },
  TR: { locale: 'tr-TR', languages: ['tr-TR', 'tr', 'en'] },
  AE: { locale: 'en-AE', languages: ['en-US', 'en', 'ar'] },
  SG: { locale: 'en-SG', languages: ['en-SG', 'en'] },
  IN: { locale: 'en-IN', languages: ['en-IN', 'en', 'hi'] },
  BR: { locale: 'pt-BR', languages: ['pt-BR', 'pt', 'en'] },
  JP: { locale: 'ja-JP', languages: ['ja-JP', 'ja', 'en'] },
  KR: { locale: 'ko-KR', languages: ['ko-KR', 'ko', 'en'] },
  HK: { locale: 'zh-HK', languages: ['zh-HK', 'zh', 'en'] }
};

const GREASE_BRANDS = [
  { brand: 'Not/A)Brand', version: '8' },
  { brand: 'Not(A:Brand', version: '99' },
  { brand: 'Not)A;Brand', version: '24' }
];

function buildChromeBrandList(majorVersion) {
  const major = String(majorVersion || '136');
  const grease = pick(GREASE_BRANDS);
  const items = [
    grease,
    { brand: 'Chromium', version: major },
    { brand: 'Google Chrome', version: major }
  ];
  // Rotate brand ordering deterministically per profile (mirrors Chromium UserAgentMetadata)
  const perms = [
    [0, 1, 2],
    [0, 2, 1],
    [1, 0, 2],
    [1, 2, 0],
    [2, 0, 1],
    [2, 1, 0]
  ];
  const order = pick(perms);
  return order.map(idx => ({ ...items[idx] }));
}

function isDesktopForm(presetKey, chosenDevice) {
  const preset = OS_PRESETS[presetKey];
  if (!preset || preset.mobile) return false;
  const label = String(chosenDevice?.label || '').toLowerCase();
  if (/book|laptop|thinkpad|xps|surface|zenbook|macbook/.test(label)) return false;
  return true;
}

function pick(arr) {
  return arr[crypto.randomInt(0, arr.length)];
}

function buildUserAgent(presetKey, preset, chromeVersion, deviceModel) {
  if (presetKey === 'windows11' || presetKey === 'windows10') {
    return `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
  }
  if (presetKey === 'macos_arm' || presetKey === 'macos_intel') {
    return `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
  }
  if (presetKey === 'linux') {
    return `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Safari/537.36`;
  }
  return `Mozilla/5.0 (Linux; Android ${preset.osVersion || '14'}; ${deviceModel}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chromeVersion} Mobile Safari/537.36`;
}

function resolveTimezoneInfo(timezone, countryCode) {
  const tz = timezone && timezone !== 'auto' ? timezone : DEFAULT_TIMEZONE;
  const known = TIMEZONES.find(t => t.tz === tz);
  if (countryCode && COUNTRY_LOCALES[countryCode.toUpperCase()]) {
    const loc = COUNTRY_LOCALES[countryCode.toUpperCase()];
    return { tz, locale: loc.locale, languages: loc.languages };
  }
  if (known) return known;
  return { tz, locale: 'en-US', languages: ['en-US', 'en'] };
}

function generateFingerprint(presetKey = 'random', options = {}) {
  const normalizedKey = presetKey === 'android' ? 'android_mobile' : presetKey;
  const hostDefaults = process.platform === 'win32'
    ? ['windows11', 'windows11', 'windows10']
    : process.platform === 'darwin'
      ? ['macos_arm', 'macos_intel']
      : ['linux', 'windows11', 'macos_arm'];
  const resolvedKey = normalizedKey === 'random' || !OS_PRESETS[normalizedKey]
    ? pick(hostDefaults)
    : normalizedKey;

  const preset = OS_PRESETS[resolvedKey];
  const chromeVersion = pick(preset.chromeVersions);
  const majorVersion = chromeVersion.split('.')[0];
  const devices = Array.isArray(preset.devices) ? preset.devices : [];
  const chosenDevice = (options.deviceId && devices.find(d => d.id === options.deviceId)) ||
    (devices.length ? pick(devices) : null);
  const resolution = chosenDevice?.resolution || pick(preset.resolutions);
  const gpu = chosenDevice?.gpu || pick(preset.gpus);
  const deviceModel = chosenDevice?.uaModel ?? (preset.deviceModels ? pick(preset.deviceModels) : '');
  const tzInfo = resolveTimezoneInfo(options.timezone || DEFAULT_TIMEZONE, options.countryCode);

  const seed = crypto.randomBytes(4).readUInt32BE(0);
  const userAgent = buildUserAgent(resolvedKey, preset, chromeVersion, deviceModel);
  const taskbarOffset = preset.mobile ? 0 : (resolvedKey.startsWith('macos') ? 25 : (resolvedKey === 'linux' ? 28 : 40));
  const desktopPc = isDesktopForm(resolvedKey, chosenDevice);

  return {
    osPreset: resolvedKey,
    osLabel: preset.label,
    deviceProfileId: chosenDevice?.id || '',
    deviceLabel: chosenDevice?.label || '',
    cpuModel: chosenDevice?.cpu || '',
    seed,
    userAgent,
    platform: preset.platform,
    mobile: preset.mobile,
    deviceModel,
    doNotTrack: null,
    userAgentData: {
      brands: buildChromeBrandList(majorVersion),
      mobile: preset.mobile,
      platform: preset.uaPlatform,
      platformVersion: preset.uaPlatformVersion,
      architecture: resolvedKey === 'macos_arm' ? 'arm' : (preset.mobile ? 'arm' : 'x86'),
      bitness: '64',
      model: deviceModel
    },
    screen: {
      width: resolution.width,
      height: resolution.height,
      availWidth: resolution.width,
      availHeight: resolution.height - taskbarOffset,
      colorDepth: 24,
      pixelDepth: 24,
      devicePixelRatio: resolution.dpr
    },
    hardware: {
      hardwareConcurrency: chosenDevice?.cores || pick(preset.cpuCores),
      deviceMemory: chosenDevice?.memory || pick(preset.memories),
      maxTouchPoints: preset.maxTouchPoints
    },
    webgl: {
      vendor: gpu.vendor,
      renderer: gpu.renderer,
      imageMode: 'real'
    },
    canvas: { mode: 'noise', noiseLevel: 2 },
    audio: { mode: 'noise' },
    clientRects: { mode: 'noise' },
    svg: { mode: 'noise' },
    media: {
      microphones: 1,
      cameras: 1,
      speakers: 1,
      batteryCharging: desktopPc ? true : crypto.randomInt(0, 2) === 1,
      batteryLevel: desktopPc ? 1 : Number((0.40 + (crypto.randomInt(0, 56) / 100)).toFixed(2)),
      rtt: pick([50, 100, 150, 200]),
      downlink: Number((3.5 + (crypto.randomInt(0, 65) / 10)).toFixed(2))
    },
    webrtc: { mode: 'disable_non_proxied_udp' },
    timezone: tzInfo.tz,
    locale: tzInfo.locale,
    languages: tzInfo.languages,
    geolocationMode: 'proxy',
    geolocation: options.geolocation || null,
    fontsMode: 'custom',
    fonts: preset.fonts
  };
}

function alignFingerprintToGeo(fingerprint, geo) {
  if (!fingerprint || !geo) return fingerprint;
  const tzInfo = resolveTimezoneInfo(geo.timezone || fingerprint.timezone, geo.countryCode);
  return {
    ...fingerprint,
    timezone: tzInfo.tz,
    locale: tzInfo.locale,
    languages: tzInfo.languages,
    geolocation: (typeof geo.lat === 'number' && typeof geo.lon === 'number')
      ? { latitude: geo.lat, longitude: geo.lon, accuracy: typeof geo.accuracy === 'number' ? geo.accuracy : 25 }
      : fingerprint.geolocation || null
  };
}

function alignFingerprintToBrowser(fingerprint, browserVersion) {
  if (!fingerprint || !browserVersion) return fingerprint;
  const match = String(browserVersion).match(/^(\d+)\./);
  if (!match) return fingerprint;
  const actualMajor = match[1];
  const fullVer = `${actualMajor}.0.0.0`;
  const updated = { ...fingerprint };
  if (typeof updated.userAgent === 'string' && /Chrome\/\d+\.\d+\.\d+\.\d+/.test(updated.userAgent)) {
    updated.userAgent = updated.userAgent.replace(/Chrome\/\d+\.\d+\.\d+\.\d+/, `Chrome/${fullVer}`);
  }
  if (updated.userAgentData && Array.isArray(updated.userAgentData.brands)) {
    updated.userAgentData = {
      ...updated.userAgentData,
      fullVersion: browserVersion,
      brands: updated.userAgentData.brands.map(b =>
        (b.brand === 'Google Chrome' || b.brand === 'Chromium')
          ? { ...b, version: actualMajor }
          : b
      )
    };
  }
  return updated;
}

module.exports = {
  PLATFORMS,
  OS_PRESETS,
  TIMEZONES,
  DEFAULT_TIMEZONE,
  buildChromeBrandList,
  generateFingerprint,
  alignFingerprintToGeo,
  alignFingerprintToBrowser
};

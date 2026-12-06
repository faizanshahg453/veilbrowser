const fs = require('fs');
const path = require('path');

function buildInjectScript(fp) {
  const configJson = JSON.stringify(fp);
  return `(() => {
  'use strict';
  const FP = ${configJson};

  function createRng(seed) {
    let a = seed >>> 0;
    return function() {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  // Native Function.prototype.toString masking
  const maskedFns = new WeakMap();
  const origFnToString = Function.prototype.toString;
  function maskNative(fn, name) {
    if (typeof fn === 'function') {
      maskedFns.set(fn, 'function ' + (name || fn.name || '') + '() { [native code] }');
    }
    return fn;
  }
  const patchedToString = {
    toString() {
      if (maskedFns.has(this)) return maskedFns.get(this);
      return origFnToString.apply(this, arguments);
    }
  }.toString;
  maskedFns.set(patchedToString, 'function toString() { [native code] }');
  Function.prototype.toString = patchedToString;

  function defineProp(obj, prop, getter, enumerable = true) {
    try {
      const wrapped = maskNative(getter, 'get ' + prop);
      Object.defineProperty(obj, prop, { get: wrapped, enumerable, configurable: true });
    } catch (_) {}
  }

  // 1. Navigator
  const navProto = Navigator.prototype;
  defineProp(navProto, 'webdriver', () => false);
  defineProp(navProto, 'userAgent', () => FP.userAgent);
  defineProp(navProto, 'platform', () => FP.platform);
  defineProp(navProto, 'hardwareConcurrency', () => Number(FP.hardware?.hardwareConcurrency || 8));
  defineProp(navProto, 'deviceMemory', () => Math.min(8, Number(FP.hardware?.deviceMemory || 8)));
  defineProp(navProto, 'maxTouchPoints', () => Number(FP.hardware?.maxTouchPoints ?? 0));
  defineProp(navProto, 'doNotTrack', () => FP.doNotTrack ?? null);
  defineProp(navProto, 'language', () => (FP.languages && FP.languages[0]) || FP.locale || 'en-US');
  defineProp(navProto, 'languages', () => Object.freeze([...(FP.languages || ['en-US', 'en'])]));

  if (FP.userAgentData) {
    const brands = Object.freeze((FP.userAgentData.brands || []).map(b => Object.freeze({ ...b })));
    const fullVer = FP.userAgentData.fullVersion || ((FP.userAgent?.match(/Chrome\\/([\\d.]+)/) || [])[1]) || '';
    const fullVersionList = Object.freeze(brands.map(b => Object.freeze({
      brand: b.brand,
      version: (b.brand === 'Google Chrome' || b.brand === 'Chromium') && fullVer ? fullVer : (b.version + '.0.0.0')
    })));
    const uadTarget = window.NavigatorUAData && window.NavigatorUAData.prototype
      ? Object.create(window.NavigatorUAData.prototype)
      : {};
    defineProp(uadTarget, 'brands', () => brands);
    defineProp(uadTarget, 'mobile', () => Boolean(FP.userAgentData.mobile));
    defineProp(uadTarget, 'platform', () => FP.userAgentData.platform);
    uadTarget.getHighEntropyValues = maskNative(async function getHighEntropyValues(hints) {
      const res = { brands, mobile: Boolean(FP.userAgentData.mobile), platform: FP.userAgentData.platform };
      if (Array.isArray(hints)) {
        if (hints.includes('platformVersion')) res.platformVersion = FP.userAgentData.platformVersion;
        if (hints.includes('architecture')) res.architecture = FP.userAgentData.architecture;
        if (hints.includes('bitness')) res.bitness = FP.userAgentData.bitness;
        if (hints.includes('model')) res.model = FP.userAgentData.model || '';
        if (hints.includes('wow64')) res.wow64 = false;
        if (hints.includes('uaFullVersion') && fullVer) res.uaFullVersion = fullVer;
        if (hints.includes('fullVersionList')) res.fullVersionList = fullVersionList;
      }
      return res;
    }, 'getHighEntropyValues');
    uadTarget.toJSON = maskNative(function toJSON() {
      return { brands, mobile: Boolean(FP.userAgentData.mobile), platform: FP.userAgentData.platform };
    }, 'toJSON');
    defineProp(navProto, 'userAgentData', () => uadTarget);
  }
  if (FP.mobile) {
    defineProp(navProto, 'pdfViewerEnabled', () => false);
    const emptyList = Object.freeze([]);
    defineProp(navProto, 'plugins', () => emptyList);
    defineProp(navProto, 'mimeTypes', () => emptyList);
    if (!('ontouchstart' in window)) {
      try { Object.defineProperty(window, 'ontouchstart', { value: null, writable: true, enumerable: true, configurable: true }); } catch (_) {}
    }
  }

  // 2. Screen & DPR & matchMedia consistency
  const scrProto = Screen.prototype;
  defineProp(scrProto, 'width', () => Number(FP.screen.width));
  defineProp(scrProto, 'height', () => Number(FP.screen.height));
  defineProp(scrProto, 'availWidth', () => Number(FP.screen.availWidth));
  defineProp(scrProto, 'availHeight', () => Number(FP.screen.availHeight));
  defineProp(scrProto, 'colorDepth', () => Number(FP.screen.colorDepth || 24));
  defineProp(scrProto, 'pixelDepth', () => Number(FP.screen.pixelDepth || 24));
  if (window.ScreenOrientation && ScreenOrientation.prototype) {
    const orientType = FP.mobile ? 'portrait-primary' : 'landscape-primary';
    defineProp(ScreenOrientation.prototype, 'type', () => orientType);
    defineProp(ScreenOrientation.prototype, 'angle', () => 0);
  }
  if (FP.screen.devicePixelRatio && Number(FP.screen.devicePixelRatio) > 0) {
    defineProp(window, 'devicePixelRatio', () => Number(FP.screen.devicePixelRatio));
  }
  if (typeof window.matchMedia === 'function' && FP.screen?.width && FP.screen?.height) {
    const origMatchMedia = window.matchMedia.bind(window);
    const sw = Number(FP.screen.width);
    const sh = Number(FP.screen.height);
    const dpr = Number(FP.screen.devicePixelRatio || 1);
    const isMob = Boolean(FP.mobile);
    const evalDeviceFeature = (q) => {
      const pm = q.match(/\\(\\s*(any-)?(pointer|hover)\\s*:\\s*(coarse|fine|none|hover)\\s*\\)/i);
      if (pm) {
        const kind = pm[2].toLowerCase();
        const val = pm[3].toLowerCase();
        if (kind === 'pointer') return val === (isMob ? 'coarse' : 'fine');
        if (kind === 'hover') return val === (isMob ? 'none' : 'hover');
      }
      const m = q.match(/\\(\\s*(min-|max-)?(device-width|device-height|resolution)\\s*:\\s*([\\d.]+)(px|dppx|dpi)?\\s*\\)/i);
      if (!m) return null;
      const prefix = (m[1] || '').toLowerCase();
      const feat = m[2].toLowerCase();
      const rawVal = Number(m[3]);
      const unit = (m[4] || 'px').toLowerCase();
      const actual = feat === 'device-width' ? sw : feat === 'device-height' ? sh : (unit === 'dpi' ? dpr * 96 : dpr);
      if (prefix === 'min-') return actual >= rawVal;
      if (prefix === 'max-') return actual <= rawVal;
      return Math.abs(actual - rawVal) < 0.01;
    };
    window.matchMedia = maskNative(function(query) {
      const mql = origMatchMedia(query);
      const override = evalDeviceFeature(String(query || ''));
      if (override === null) return mql;
      return new Proxy(mql, {
        get(target, prop) {
          if (prop === 'matches') return override;
          const v = Reflect.get(target, prop);
          return typeof v === 'function' ? v.bind(target) : v;
        }
      });
    }, 'matchMedia');
  }

  // 3. Canvas noise (when mode === 'noise') — clone to offscreen canvas so live canvas is never mutated
  if (!FP.canvas || FP.canvas.mode === 'noise') {
    const origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
    const applyPixelNoise = (data, w, h) => {
      const rng = createRng(FP.seed ^ (w * 31 + h));
      const step = Math.max(4, Math.floor(data.length / 256 / 4) * 4);
      for (let i = 0; i + 3 < data.length; i += step) {
        if (data[i + 3] === 0) continue; // never corrupt transparent pixels
        const ch = i + (Math.floor(rng() * 3));
        data[ch] = Math.max(0, Math.min(255, data[ch] + (rng() > 0.5 ? 1 : -1)));
      }
    };

    CanvasRenderingContext2D.prototype.getImageData = maskNative(function(sx, sy, sw, sh) {
      const img = origGetImageData.apply(this, arguments);
      if (img && img.data && img.data.length && sw * sh <= 2000000) {
        applyPixelNoise(img.data, img.width, img.height);
      }
      return img;
    }, 'getImageData');

    const cloneWithNoise = (sourceCanvas) => {
      try {
        const w = sourceCanvas.width;
        const h = sourceCanvas.height;
        if (!w || !h || w * h > 2000000) return sourceCanvas;
        const srcCtx = sourceCanvas.getContext('2d');
        if (!srcCtx) return sourceCanvas;
        const copy = document.createElement('canvas');
        copy.width = w;
        copy.height = h;
        const copyCtx = copy.getContext('2d');
        if (!copyCtx) return sourceCanvas;
        copyCtx.drawImage(sourceCanvas, 0, 0);
        const img = origGetImageData.call(copyCtx, 0, 0, w, h);
        applyPixelNoise(img.data, w, h);
        copyCtx.putImageData(img, 0, 0);
        return copy;
      } catch (_) {
        return sourceCanvas;
      }
    };

    const origToDataURL = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = maskNative(function(...args) {
      const target = cloneWithNoise(this);
      return origToDataURL.apply(target, args);
    }, 'toDataURL');

    const origToBlob = HTMLCanvasElement.prototype.toBlob;
    HTMLCanvasElement.prototype.toBlob = maskNative(function(...args) {
      const target = cloneWithNoise(this);
      return origToBlob.apply(target, args);
    }, 'toBlob');

    if (window.OffscreenCanvasRenderingContext2D && OffscreenCanvasRenderingContext2D.prototype.getImageData) {
      const origOffGetImg = OffscreenCanvasRenderingContext2D.prototype.getImageData;
      OffscreenCanvasRenderingContext2D.prototype.getImageData = maskNative(function(sx, sy, sw, sh) {
        const img = origOffGetImg.apply(this, arguments);
        if (img && img.data && img.data.length && sw * sh <= 2000000) {
          applyPixelNoise(img.data, img.width, img.height);
        }
        return img;
      }, 'getImageData');
    }

    if (window.OffscreenCanvas && OffscreenCanvas.prototype.convertToBlob) {
      const origConvertToBlob = OffscreenCanvas.prototype.convertToBlob;
      OffscreenCanvas.prototype.convertToBlob = maskNative(async function(...args) {
        try {
          const w = this.width;
          const h = this.height;
          if (w && h && w * h <= 2000000 && this.getContext('2d')) {
            const copy = new OffscreenCanvas(w, h);
            const cctx = copy.getContext('2d');
            if (cctx) {
              cctx.drawImage(this, 0, 0);
              const img = cctx.getImageData(0, 0, w, h);
              cctx.putImageData(img, 0, 0);
              return origConvertToBlob.apply(copy, args);
            }
          }
        } catch (_) {}
        return origConvertToBlob.apply(this, args);
      }, 'convertToBlob');
    }
  }

  // 4. WebGL Vendor & Renderer
  const patchWebGL = (Ctx) => {
    if (!Ctx || !Ctx.prototype) return;
    const origGetParam = Ctx.prototype.getParameter;
    Ctx.prototype.getParameter = maskNative(function(param) {
      if (param === 0x9245 && FP.webgl?.vendor) return FP.webgl.vendor;
      if (param === 0x9246 && FP.webgl?.renderer) return FP.webgl.renderer;
      return origGetParam.apply(this, arguments);
    }, 'getParameter');
  };
  patchWebGL(window.WebGLRenderingContext);
  patchWebGL(window.WebGL2RenderingContext);

  // 5. AudioContext noise (when mode === 'noise')
  if ((!FP.audio || FP.audio.mode === 'noise') && window.AudioBuffer && AudioBuffer.prototype.getChannelData) {
    const origGetChannelData = AudioBuffer.prototype.getChannelData;
    const patchedBuffers = new WeakSet();
    const applyAudioNoise = (arr, channel) => {
      const rng = createRng(FP.seed + channel);
      const step = Math.max(1, Math.floor(arr.length / 64));
      for (let i = 0; i < arr.length; i += step) {
        arr[i] += (rng() - 0.5) * 1e-7;
      }
    };
    AudioBuffer.prototype.getChannelData = maskNative(function(channel) {
      const data = origGetChannelData.apply(this, arguments);
      if (!patchedBuffers.has(data)) {
        patchedBuffers.add(data);
        applyAudioNoise(data, channel);
      }
      return data;
    }, 'getChannelData');
    if (AudioBuffer.prototype.copyFromChannel) {
      const origCopyFrom = AudioBuffer.prototype.copyFromChannel;
      AudioBuffer.prototype.copyFromChannel = maskNative(function(dest, channelNumber, bufferOffset) {
        origCopyFrom.apply(this, arguments);
        if (dest && dest.length && (!bufferOffset || bufferOffset === 0)) {
          applyAudioNoise(dest, channelNumber || 0);
        }
      }, 'copyFromChannel');
    }
  }

  // 6. ClientRects & SVG geometry subtle deterministic noise
  if (!FP.clientRects || FP.clientRects.mode === 'noise') {
    const jitter = (createRng(FP.seed ^ 0x9E3779B9)() - 0.5) * 0.0001;
    const origGetRect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = maskNative(function() {
      const r = origGetRect.apply(this, arguments);
      if (!r || r.width === 0 || r.height === 0) return r;
      return new DOMRect(r.x, r.y, r.width + jitter, r.height + jitter);
    }, 'getBoundingClientRect');
  }

  if ((!FP.svg || FP.svg.mode === 'noise') && window.SVGGraphicsElement && SVGGraphicsElement.prototype.getBBox) {
    const jitter = (createRng(FP.seed ^ 0x85EBCA6B)() - 0.5) * 0.0002;
    const origGetBBox = SVGGraphicsElement.prototype.getBBox;
    SVGGraphicsElement.prototype.getBBox = maskNative(function() {
      const b = origGetBBox.apply(this, arguments);
      return { x: b.x + jitter, y: b.y + jitter, width: b.width, height: b.height };
    }, 'getBBox');
  }

  // 7. MediaDevices & Battery & NetworkInformation
  if (FP.media && navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
    navigator.mediaDevices.enumerateDevices = maskNative(async function() {
      const list = [];
      const rng = createRng(FP.seed ^ 0x12345);
      const makeId = () => Math.floor(rng() * 1e16).toString(16);
      for (let i = 0; i < (FP.media.microphones ?? 1); i++) {
        list.push({ deviceId: makeId(), kind: 'audioinput', label: '', groupId: makeId(), toJSON() { return this; } });
      }
      for (let i = 0; i < (FP.media.cameras ?? 1); i++) {
        list.push({ deviceId: makeId(), kind: 'videoinput', label: '', groupId: makeId(), toJSON() { return this; } });
      }
      for (let i = 0; i < (FP.media.speakers ?? 1); i++) {
        list.push({ deviceId: makeId(), kind: 'audiooutput', label: '', groupId: makeId(), toJSON() { return this; } });
      }
      return list;
    }, 'enumerateDevices');
  }

  if (FP.media && navigator.getBattery) {
    const bat = {
      charging: Boolean(FP.media.batteryCharging),
      chargingTime: FP.media.batteryCharging ? 1800 : Infinity,
      dischargingTime: FP.media.batteryCharging ? Infinity : 14400,
      level: Number(FP.media.batteryLevel ?? 0.85),
      addEventListener() {}, removeEventListener() {}
    };
    navigator.getBattery = maskNative(async function() { return bat; }, 'getBattery');
  }

  if (FP.media && navigator.connection) {
    defineProp(navigator.connection, 'rtt', () => Number(FP.media.rtt ?? 150));
    defineProp(navigator.connection, 'downlink', () => Number(FP.media.downlink ?? 5.15));
  }

  // 8. Timezone (Intl, Date.getTimezoneOffset, Date.toString, Date.toLocale*)
  if (FP.timezone && FP.timezone !== 'auto') {
    const OrigDateTimeFormat = Intl.DateTimeFormat;
    const withTz = (locales, options) => {
      const opts = options ? { ...options } : {};
      if (!opts.timeZone) opts.timeZone = FP.timezone;
      return [locales || FP.locale, opts];
    };
    Intl.DateTimeFormat = maskNative(new Proxy(OrigDateTimeFormat, {
      apply(target, thisArg, args) {
        return Reflect.apply(target, thisArg, withTz(args[0], args[1]));
      },
      construct(target, args, newTarget) {
        return Reflect.construct(target, withTz(args[0], args[1]), newTarget);
      }
    }), 'DateTimeFormat');

    const offsetFmt = new OrigDateTimeFormat('en-US', {
      timeZone: FP.timezone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hour12: false
    });
    Date.prototype.getTimezoneOffset = maskNative(function() {
      try {
        if (isNaN(this.getTime())) return NaN;
        const parts = {};
        for (const p of offsetFmt.formatToParts(this)) parts[p.type] = p.value;
        const h24 = parts.hour === '24' ? 0 : Number(parts.hour);
        const targetUtcMs = Date.UTC(
          Number(parts.year),
          Number(parts.month) - 1,
          Number(parts.day),
          h24,
          Number(parts.minute),
          Number(parts.second)
        );
        const alignedNowMs = Math.floor(this.getTime() / 1000) * 1000;
        return Math.round((alignedNowMs - targetUtcMs) / 60000);
      } catch (_) { return 0; }
    }, 'getTimezoneOffset');

    const OrigDateToString = Date.prototype.toString;
    const OrigDateToDateString = Date.prototype.toDateString;
    const OrigDateToTimeString = Date.prototype.toTimeString;
    const OrigToLocaleString = Date.prototype.toLocaleString;
    const OrigToLocaleDateString = Date.prototype.toLocaleDateString;
    const OrigToLocaleTimeString = Date.prototype.toLocaleTimeString;
    const strFmt = new OrigDateTimeFormat('en-US', {
      timeZone: FP.timezone,
      weekday: 'short', month: 'short', day: '2-digit', year: 'numeric',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
      timeZoneName: 'long'
    });
    const formatTzParts = (date) => {
      const d = new Date(date.getTime());
      if (isNaN(d.getTime())) return null;
      const offsetMin = -d.getTimezoneOffset();
      const sign = offsetMin >= 0 ? '+' : '-';
      const absMin = Math.abs(offsetMin);
      const hh = String(Math.floor(absMin / 60)).padStart(2, '0');
      const mm = String(absMin % 60).padStart(2, '0');
      const gmt = 'GMT' + sign + hh + mm;
      const parts = Object.fromEntries(strFmt.formatToParts(d).map(p => [p.type, p.value]));
      const h24 = parts.hour === '24' ? '00' : parts.hour;
      const dateStr = parts.weekday + ' ' + parts.month + ' ' + parts.day + ' ' + parts.year;
      const timeStr = h24 + ':' + parts.minute + ':' + parts.second + ' ' + gmt + ' (' + (parts.timeZoneName || FP.timezone) + ')';
      return { dateStr, timeStr };
    };
    Date.prototype.toString = maskNative(function() {
      try {
        const p = formatTzParts(this);
        return p ? (p.dateStr + ' ' + p.timeStr) : OrigDateToString.call(this);
      } catch (_) { return OrigDateToString.call(this); }
    }, 'toString');
    Date.prototype.toDateString = maskNative(function() {
      try {
        const p = formatTzParts(this);
        return p ? p.dateStr : OrigDateToDateString.call(this);
      } catch (_) { return OrigDateToDateString.call(this); }
    }, 'toDateString');
    Date.prototype.toTimeString = maskNative(function() {
      try {
        const p = formatTzParts(this);
        return p ? p.timeStr : OrigDateToTimeString.call(this);
      } catch (_) { return OrigDateToTimeString.call(this); }
    }, 'toTimeString');
    Date.prototype.toLocaleString = maskNative(function(locales, options) {
      const [loc, opts] = withTz(locales, options);
      return OrigToLocaleString.call(this, loc, opts);
    }, 'toLocaleString');
    Date.prototype.toLocaleDateString = maskNative(function(locales, options) {
      const [loc, opts] = withTz(locales, options);
      return OrigToLocaleDateString.call(this, loc, opts);
    }, 'toLocaleDateString');
    Date.prototype.toLocaleTimeString = maskNative(function(locales, options) {
      const [loc, opts] = withTz(locales, options);
      return OrigToLocaleTimeString.call(this, loc, opts);
    }, 'toLocaleTimeString');
  }

  // 9. Geolocation
  if (FP.geolocationMode !== 'block' && FP.geolocation && navigator.geolocation) {
    const geoPos = {
      coords: {
        latitude: FP.geolocation.latitude,
        longitude: FP.geolocation.longitude,
        accuracy: FP.geolocation.accuracy || 25,
        altitude: null, altitudeAccuracy: null, heading: null, speed: null
      },
      timestamp: Date.now()
    };
    navigator.geolocation.getCurrentPosition = maskNative(function(success) {
      if (typeof success === 'function') setTimeout(() => success({ ...geoPos, timestamp: Date.now() }), 10);
    }, 'getCurrentPosition');
    navigator.geolocation.watchPosition = maskNative(function(success) {
      if (typeof success === 'function') setTimeout(() => success({ ...geoPos, timestamp: Date.now() }), 10);
      return 1;
    }, 'watchPosition');
  }
  // 10. Custom Font Enforcement
  if (FP.fontsMode === 'custom' && Array.isArray(FP.fonts) && FP.fonts.length) {
    const allowedFonts = new Set(FP.fonts.map(f => String(f).toLowerCase()));
    const genericFonts = new Set(['serif', 'sans-serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-serif', 'ui-sans-serif', 'ui-monospace', 'ui-rounded', 'emoji', 'math', 'fangsong']);
    if (window.FontFaceSet && FontFaceSet.prototype.check) {
      const origCheck = FontFaceSet.prototype.check;
      FontFaceSet.prototype.check = maskNative(function(fontStr) {
        try {
          const match = String(fontStr).match(/['"]([^'"]+)['"]|\\b([A-Za-z][A-Za-z0-9\\s-]+)$/);
          const fam = (match && (match[1] || match[2]) || '').trim().toLowerCase();
          if (fam && !genericFonts.has(fam) && !allowedFonts.has(fam)) {
            const loaded = Array.from(this).some(ff => ff.family && ff.family.replace(/['"]/g, '').toLowerCase() === fam);
            if (!loaded) return false;
          }
        } catch (_) {}
        return origCheck.apply(this, arguments);
      }, 'check');
    }
    const origMeasureText = CanvasRenderingContext2D.prototype.measureText;
    CanvasRenderingContext2D.prototype.measureText = maskNative(function(text) {
      const currentFont = this.font || '';
      const parts = currentFont.split(',');
      if (parts.length > 0) {
        const primary = parts[0].replace(/^\\s*[\\d.]+\\s*(px|pt|em|rem|%)\\s*/i, '').replace(/['"]/g, '').trim().toLowerCase();
        if (primary && !genericFonts.has(primary) && !allowedFonts.has(primary)) {
          const saved = this.font;
          try {
            this.font = currentFont.replace(parts[0], '16px sans-serif');
            return origMeasureText.apply(this, arguments);
          } finally {
            this.font = saved;
          }
        }
      }
      return origMeasureText.apply(this, arguments);
    }, 'measureText');
  }
  // 11. Locale & WebGPU & Window Outer Dimensions
  if (FP.locale) {
    const OrigNumberFormat = Intl.NumberFormat;
    Intl.NumberFormat = maskNative(new Proxy(OrigNumberFormat, {
      apply(target, thisArg, args) {
        return Reflect.apply(target, thisArg, [args[0] || FP.locale, args[1]]);
      },
      construct(target, args, newTarget) {
        return Reflect.construct(target, [args[0] || FP.locale, args[1]], newTarget);
      }
    }), 'NumberFormat');
  }

  if (navigator.gpu && typeof navigator.gpu.requestAdapter === 'function' && FP.webgl?.vendor) {
    const origRequestAdapter = navigator.gpu.requestAdapter.bind(navigator.gpu);
    navigator.gpu.requestAdapter = maskNative(async function(opts) {
      const adapter = await origRequestAdapter(opts);
      if (!adapter) return adapter;
      try {
        const vendorName = String(FP.webgl.vendor).toLowerCase().includes('nvidia')
          ? 'nvidia'
          : String(FP.webgl.vendor).toLowerCase().includes('amd')
            ? 'amd'
            : String(FP.webgl.vendor).toLowerCase().includes('apple')
              ? 'apple'
              : 'intel';
        const spoofInfo = {
          vendor: vendorName,
          architecture: vendorName === 'apple' ? 'common-3' : 'gen-12lp',
          device: '',
          description: FP.webgl.renderer || ''
        };
        if (adapter.info) {
          defineProp(adapter, 'info', () => spoofInfo);
        }
        if (typeof adapter.requestAdapterInfo === 'function') {
          adapter.requestAdapterInfo = maskNative(async () => spoofInfo, 'requestAdapterInfo');
        }
      } catch (_) {}
      return adapter;
    }, 'requestAdapter');
  }

  if (FP.screen && Number(FP.screen.width) > 0) {
    if (window.outerWidth === 0) defineProp(window, 'outerWidth', () => Number(FP.screen.availWidth || FP.screen.width));
    if (window.outerHeight === 0) defineProp(window, 'outerHeight', () => Number(FP.screen.availHeight || FP.screen.height));
  }

  // 12. WebRTC LAN / mDNS IP leak guard
  if ((!FP.webrtc || FP.webrtc.mode !== 'real') && typeof window.RTCPeerConnection === 'function') {
    const isPrivateCandidate = (candStr) => {
      if (!candStr) return false;
      if (/\\.local\\b/i.test(candStr) || /\\btyp host\\b/i.test(candStr)) return true;
      return /\\b(10\\.\\d+\\.\\d+\\.\\d+|192\\.168\\.\\d+\\.\\d+|172\\.(1[6-9]|2\\d|3[01])\\.\\d+\\.\\d+|127\\.\\d+\\.\\d+\\.\\d+|169\\.254\\.\\d+\\.\\d+)\\b/.test(candStr);
    };
    const OrigRTC = window.RTCPeerConnection;
    window.RTCPeerConnection = maskNative(new Proxy(OrigRTC, {
      construct(target, args, newTarget) {
        const pc = Reflect.construct(target, args, newTarget);
        const origAdd = pc.addEventListener.bind(pc);
        pc.addEventListener = maskNative(function(type, listener, opts) {
          if (type === 'icecandidate' && typeof listener === 'function') {
            const wrapped = function(ev) {
              if (ev && ev.candidate && isPrivateCandidate(ev.candidate.candidate)) return;
              return listener.call(this, ev);
            };
            return origAdd(type, wrapped, opts);
          }
          return origAdd(type, listener, opts);
        }, 'addEventListener');
        let userOnIce = null;
        try {
          Object.defineProperty(pc, 'onicecandidate', {
            configurable: true,
            enumerable: true,
            get() { return userOnIce; },
            set(fn) {
              userOnIce = fn;
              origAdd('icecandidate', (ev) => {
                if (typeof userOnIce !== 'function') return;
                if (ev && ev.candidate && isPrivateCandidate(ev.candidate.candidate)) return;
                userOnIce.call(pc, ev);
              });
            }
          });
        } catch (_) {}
        return pc;
      }
    }), 'RTCPeerConnection');
  }

  // 13. Permissions API consistency
  if (navigator.permissions && typeof navigator.permissions.query === 'function' && typeof Notification !== 'undefined') {
    const origQuery = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = maskNative(function(desc) {
      if (desc && desc.name === 'notifications' && Notification.permission === 'default') {
        return origQuery(desc).then((status) => {
          if (status && status.state === 'denied') {
            return { state: 'prompt', name: 'notifications', onchange: null, addEventListener() {}, removeEventListener() {} };
          }
          return status;
        });
      }
      return origQuery(desc);
    }, 'query');
  }

  // 14. SpeechSynthesis voices OS-coherent masking
  if (window.speechSynthesis && typeof window.speechSynthesis.getVoices === 'function') {
    const lang = (FP.languages && FP.languages[0]) || FP.locale || 'en-US';
    const osKey = String(FP.osPreset || '');
    const spoofVoices = osKey.startsWith('macos')
      ? [{ name: 'Samantha', lang: 'en-US', localService: true, default: true, voiceURI: 'Samantha' }]
      : osKey.startsWith('android')
        ? [{ name: 'Google US English', lang, localService: false, default: true, voiceURI: 'Google US English' }]
        : osKey.startsWith('linux')
          ? []
          : [{ name: 'Microsoft David - English (United States)', lang: 'en-US', localService: true, default: true, voiceURI: 'Microsoft David - English (United States)' }];
    window.speechSynthesis.getVoices = maskNative(function() {
      return spoofVoices.map(v => Object.freeze({ ...v }));
    }, 'getVoices');
  }

  // 15. Blob Web Worker navigator/timezone parity (classic blob: workers)
  if (typeof window.Worker === 'function') {
    const OrigWorker = window.Worker;
    const workerShim = '(' + function(cfg) {
      try {
        var np = self.Navigator ? self.Navigator.prototype : self.navigator;
        var def = function(o, k, val) {
          try { Object.defineProperty(o, k, { get: function() { return val; }, configurable: true }); } catch (_) {}
        };
        if (cfg.userAgent) def(np, 'userAgent', cfg.userAgent);
        if (cfg.platform) def(np, 'platform', cfg.platform);
        if (cfg.hw) def(np, 'hardwareConcurrency', cfg.hw);
        if (cfg.mem) def(np, 'deviceMemory', cfg.mem);
        if (cfg.langs && cfg.langs.length) {
          def(np, 'language', cfg.langs[0]);
          def(np, 'languages', Object.freeze(cfg.langs.slice()));
        }
        if (cfg.tz && cfg.tz !== 'auto' && self.Intl && self.Intl.DateTimeFormat) {
          var OrigDTF = self.Intl.DateTimeFormat;
          self.Intl.DateTimeFormat = new Proxy(OrigDTF, {
            apply: function(t, a, args) {
              var opts = Object.assign({}, args[1] || {});
              if (!opts.timeZone) opts.timeZone = cfg.tz;
              return Reflect.apply(t, a, [args[0], opts]);
            },
            construct: function(t, args, nt) {
              var opts = Object.assign({}, args[1] || {});
              if (!opts.timeZone) opts.timeZone = cfg.tz;
              return Reflect.construct(t, [args[0], opts], nt);
            }
          });
        }
      } catch (_) {}
    }.toString() + ')(' + JSON.stringify({
      userAgent: FP.userAgent,
      platform: FP.platform,
      hw: Number(FP.hardware?.hardwareConcurrency || 8),
      mem: Math.min(8, Number(FP.hardware?.deviceMemory || 8)),
      langs: FP.languages || ['en-US', 'en'],
      tz: FP.timezone || ''
    }) + ');\\n';
    window.Worker = maskNative(new Proxy(OrigWorker, {
      construct(target, args, newTarget) {
        try {
          const rawUrl = String(args[0] || '');
          const opts = args[1];
          if (rawUrl.startsWith('blob:') && (!opts || opts.type !== 'module')) {
            const wrappedBlob = new Blob([workerShim + 'importScripts(' + JSON.stringify(rawUrl) + ');'], { type: 'application/javascript' });
            const wrappedUrl = URL.createObjectURL(wrappedBlob);
            return Reflect.construct(target, [wrappedUrl, opts], newTarget);
          }
        } catch (_) {}
        return Reflect.construct(target, args, newTarget);
      }
    }), 'Worker');
  }
})();
`;
}

function buildDnrRules(fp) {
  const httpsHeaders = [];
  const allHeaders = [];
  if (fp.userAgent) {
    httpsHeaders.push({ header: 'User-Agent', operation: 'set', value: fp.userAgent });
    allHeaders.push({ header: 'User-Agent', operation: 'set', value: fp.userAgent });
  }
  if (Array.isArray(fp.languages) && fp.languages.length) {
    const acceptLang = fp.languages
      .map((l, i) => (i === 0 ? l : `${l};q=${Math.max(0.1, 1 - i * 0.1).toFixed(1)}`))
      .join(',');
    httpsHeaders.push({ header: 'Accept-Language', operation: 'set', value: acceptLang });
    allHeaders.push({ header: 'Accept-Language', operation: 'set', value: acceptLang });
  }
  if (fp.userAgentData) {
    if (Array.isArray(fp.userAgentData.brands) && fp.userAgentData.brands.length) {
      const chUa = fp.userAgentData.brands.map(b => `"${b.brand}";v="${b.version}"`).join(', ');
      httpsHeaders.push({ header: 'Sec-CH-UA', operation: 'set', value: chUa });
    }
    httpsHeaders.push({ header: 'Sec-CH-UA-Mobile', operation: 'set', value: fp.userAgentData.mobile ? '?1' : '?0' });
    if (fp.userAgentData.platform) {
      httpsHeaders.push({ header: 'Sec-CH-UA-Platform', operation: 'set', value: `"${fp.userAgentData.platform}"` });
    }
  }
  const rules = [];
  const resourceTypes = ['main_frame', 'sub_frame', 'xmlhttprequest', 'script', 'image', 'font', 'stylesheet', 'other'];
  if (httpsHeaders.length) {
    rules.push({
      id: 1,
      priority: 2,
      action: { type: 'modifyHeaders', requestHeaders: httpsHeaders },
      condition: { urlSchemes: ['https'], resourceTypes }
    });
  }
  if (allHeaders.length) {
    rules.push({
      id: 2,
      priority: 1,
      action: { type: 'modifyHeaders', requestHeaders: allHeaders },
      condition: { urlSchemes: ['http'], resourceTypes }
    });
  }
  return rules;
}

function writeProfileExtension(extensionDir, fingerprint) {
  fs.mkdirSync(extensionDir, { recursive: true });
  const rules = buildDnrRules(fingerprint);
  const manifest = {
    manifest_version: 3,
    name: 'Profile Environment Guard',
    version: '1.0.0',
    description: 'Applies isolated profile device parameters.',
    permissions: rules.length ? ['declarativeNetRequest'] : [],
    host_permissions: rules.length ? ['<all_urls>'] : [],
    declarative_net_request: rules.length
      ? { rule_resources: [{ id: 'headers_rules', enabled: true, path: 'rules.json' }] }
      : undefined,
    content_scripts: [
      { matches: ['<all_urls>'], js: ['inject.js'], run_at: 'document_start', all_frames: true, match_about_blank: true, world: 'MAIN' }
    ]
  };
  if (rules.length) {
    fs.writeFileSync(path.join(extensionDir, 'rules.json'), JSON.stringify(rules), 'utf8');
  }
  fs.writeFileSync(path.join(extensionDir, 'manifest.json'), JSON.stringify(manifest, null, 2), 'utf8');
  fs.writeFileSync(path.join(extensionDir, 'inject.js'), buildInjectScript(fingerprint), 'utf8');
}

module.exports = { buildInjectScript, buildDnrRules, writeProfileExtension };

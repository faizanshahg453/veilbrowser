const fs = require('fs');
const path = require('path');

function buildInjectScript(fp) {
  const configJson = JSON.stringify(fp || {});
  return `(() => {
  'use strict';
  const FP = ${configJson} || {};

  function createRng(seed) {
    let a = (seed || 1) >>> 0;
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
      const rawWrapped = maskNative(getter, 'get ' + prop);
      const isProto = Boolean(
        obj &&
        typeof obj === 'object' &&
        (obj === (typeof Navigator !== 'undefined' && Navigator.prototype) ||
         obj === (typeof Screen !== 'undefined' && Screen.prototype) ||
         obj === (typeof ScreenOrientation !== 'undefined' && ScreenOrientation.prototype) ||
         obj === (typeof NavigatorUAData !== 'undefined' && NavigatorUAData.prototype))
      );
      const wrapped = isProto
        ? maskNative(function() {
            if (!obj.isPrototypeOf(this)) {
              throw new TypeError('Illegal invocation');
            }
            return rawWrapped.apply(this, arguments);
          }, 'get ' + prop)
        : rawWrapped;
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
    defineProp(uadTarget, 'brands', () => brands, false);
    defineProp(uadTarget, 'mobile', () => Boolean(FP.userAgentData.mobile), false);
    defineProp(uadTarget, 'platform', () => FP.userAgentData.platform, false);
    Object.defineProperty(uadTarget, 'getHighEntropyValues', {
      value: maskNative(function getHighEntropyValues(hints) {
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
        return Promise.resolve(res);
      }, 'getHighEntropyValues'),
      enumerable: false,
      configurable: true
    });
    Object.defineProperty(uadTarget, 'toJSON', {
      value: maskNative(function toJSON() {
        return { brands, mobile: Boolean(FP.userAgentData.mobile), platform: FP.userAgentData.platform };
      }, 'toJSON'),
      enumerable: false,
      configurable: true
    });
    defineProp(navProto, 'userAgentData', () => uadTarget);
  }
  if (FP.mobile) {
    defineProp(navProto, 'pdfViewerEnabled', () => false);
    const emptyList = Object.freeze(Object.create(window.PluginArray ? window.PluginArray.prototype : Array.prototype));
    const emptyMime = Object.freeze(Object.create(window.MimeTypeArray ? window.MimeTypeArray.prototype : Array.prototype));
    defineProp(navProto, 'plugins', () => emptyList);
    defineProp(navProto, 'mimeTypes', () => emptyMime);
    if (!('ontouchstart' in window)) {
      try { Object.defineProperty(window, 'ontouchstart', { value: null, writable: true, enumerable: true, configurable: true }); } catch (_) {}
    }
  }

  // 2. Screen & DPR & matchMedia consistency
  if (FP.screen) {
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
    if (typeof window.matchMedia === 'function' && FP.screen.width && FP.screen.height) {
      const origMatchMedia = window.matchMedia.bind(window);
      const sw = Number(FP.screen.width);
      const sh = Number(FP.screen.height);
      const dpr = Number(FP.screen.devicePixelRatio || 1);
      const isMob = Boolean(FP.mobile);
      const evalSingleTerm = (term) => {
        const pm = term.match(/^\\(\\s*(any-)?(pointer|hover)\\s*:\\s*(coarse|fine|none|hover)\\s*\\)$/i);
        if (pm) {
          const kind = pm[2].toLowerCase();
          const val = pm[3].toLowerCase();
          if (kind === 'pointer') return val === (isMob ? 'coarse' : 'fine');
          if (kind === 'hover') return val === (isMob ? 'none' : 'hover');
        }
        const m = term.match(/^\\(\\s*(min-|max-)?(device-width|device-height|resolution)\\s*:\\s*([\\d.]+)(px|dppx|dpi|x)?\\s*\\)$/i);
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
      const evalDeviceFeature = (q) => {
        const branches = String(q || '').split(',').map(s => s.trim()).filter(Boolean);
        if (!branches.length) return null;
        let sawKnown = false;
        for (const branch of branches) {
          const terms = branch.split(/\\band\\b/i).map(s => s.trim()).filter(Boolean);
          let branchOk = true;
          for (const t of terms) {
            if (!t.startsWith('(')) continue;
            const res = evalSingleTerm(t);
            if (res === null) {
              branchOk = null;
              break;
            }
            sawKnown = true;
            if (!res) { branchOk = false; break; }
          }
          if (branchOk === true) return true;
          if (branchOk === null && !sawKnown) return null;
        }
        return sawKnown ? false : null;
      };
      const overrideMatchesMap = new WeakMap();
      if (window.MediaQueryList && MediaQueryList.prototype) {
        const origMatchesDesc = Object.getOwnPropertyDescriptor(MediaQueryList.prototype, 'matches');
        if (origMatchesDesc && origMatchesDesc.get) {
          Object.defineProperty(MediaQueryList.prototype, 'matches', {
            configurable: true,
            enumerable: true,
            get: maskNative(function() {
              if (overrideMatchesMap.has(this)) return overrideMatchesMap.get(this);
              return origMatchesDesc.get.call(this);
            }, 'get matches')
          });
        }
      }
      window.matchMedia = maskNative(function(query) {
        const mql = origMatchMedia(query);
        const override = evalDeviceFeature(query);
        if (override !== null && mql) {
          overrideMatchesMap.set(mql, override);
        }
        return mql;
      }, 'matchMedia');
    }
  }

  // 3. Canvas noise (coordinate-consistent across sub-rectangles & handles WebGL canvases)
  if ((!FP.canvas || FP.canvas.mode === 'noise') && typeof CanvasRenderingContext2D !== 'undefined' && typeof HTMLCanvasElement !== 'undefined') {
    const origGetImageData = CanvasRenderingContext2D.prototype.getImageData;
    const coordHash = (x, y) => {
      let h = (FP.seed ^ Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263)) | 0;
      h = Math.imul(h ^ (h >>> 13), 1274126177) | 0;
      return (h ^ (h >>> 16)) >>> 0;
    };
    const applyPixelNoise = (data, sx, sy, sw) => {
      const originX = Number(sx) || 0;
      const originY = Number(sy) || 0;
      const stride = Math.max(1, Number(sw) || 1);
      for (let i = 0; i + 3 < data.length; i += 4) {
        if (data[i + 3] === 0) continue; // never corrupt transparent pixels
        const pIdx = i >> 2;
        const x = originX + (pIdx % stride);
        const y = originY + Math.floor(pIdx / stride);
        const h = coordHash(x, y);
        if ((h & 0x3f) === 0) {
          const ch = i + ((h >>> 6) % 3);
          const delta = (h & 0x100) ? 1 : -1;
          data[ch] = Math.max(0, Math.min(255, data[ch] + delta));
        }
      }
    };

    CanvasRenderingContext2D.prototype.getImageData = maskNative(function(sx, sy, sw, sh) {
      const img = origGetImageData.apply(this, arguments);
      if (img && img.data && img.data.length && sw * sh <= 2000000) {
        applyPixelNoise(img.data, sx, sy, img.width);
      }
      return img;
    }, 'getImageData');

    const cloneWithNoise = (sourceCanvas) => {
      try {
        const w = sourceCanvas.width;
        const h = sourceCanvas.height;
        if (!w || !h || w * h > 2000000) return sourceCanvas;
        const copy = document.createElement('canvas');
        copy.width = w;
        copy.height = h;
        const copyCtx = copy.getContext('2d');
        if (!copyCtx) return sourceCanvas;
        copyCtx.drawImage(sourceCanvas, 0, 0);
        const img = origGetImageData.call(copyCtx, 0, 0, w, h);
        applyPixelNoise(img.data, 0, 0, w);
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
          applyPixelNoise(img.data, sx, sy, img.width);
        }
        return img;
      }, 'getImageData');
    }

    if (window.OffscreenCanvas && OffscreenCanvas.prototype.convertToBlob) {
      const origConvertToBlob = OffscreenCanvas.prototype.convertToBlob;
      OffscreenCanvas.prototype.convertToBlob = maskNative(function(...args) {
        try {
          const w = this.width;
          const h = this.height;
          if (w && h && w * h <= 2000000) {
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

  // 4. WebGL Vendor & Renderer (respects WEBGL_debug_renderer_info activation state)
  const debugExtContexts = new WeakSet();
  const patchWebGL = (Ctx) => {
    if (!Ctx || !Ctx.prototype) return;
    const origGetExt = Ctx.prototype.getExtension;
    Ctx.prototype.getExtension = maskNative(function(name) {
      const res = origGetExt.apply(this, arguments);
      if (res && String(name || '').toLowerCase() === 'webgl_debug_renderer_info') {
        debugExtContexts.add(this);
      }
      return res;
    }, 'getExtension');
    const origGetParam = Ctx.prototype.getParameter;
    Ctx.prototype.getParameter = maskNative(function(param) {
      if ((param === 0x9245 || param === 0x9246) && debugExtContexts.has(this)) {
        if (param === 0x9245 && FP.webgl?.vendor) return FP.webgl.vendor;
        if (param === 0x9246 && FP.webgl?.renderer) return FP.webgl.renderer;
      }
      return origGetParam.apply(this, arguments);
    }, 'getParameter');
  };
  patchWebGL(window.WebGLRenderingContext);
  patchWebGL(window.WebGL2RenderingContext);

  // 5. AudioContext & AnalyserNode noise (tracks AudioBuffer instance so copyFromChannel won't double-noise)
  if ((!FP.audio || FP.audio.mode === 'noise') && window.AudioBuffer && AudioBuffer.prototype.getChannelData) {
    const origGetChannelData = AudioBuffer.prototype.getChannelData;
    const patchedAudioBuffers = new WeakSet();
    const applyAudioNoise = (arr, channel, offset = 0) => {
      const rng = createRng((FP.seed || 1) + (channel * 31) + (Number(offset) || 0));
      const step = Math.max(1, Math.floor(arr.length / 64));
      for (let i = 0; i < arr.length; i += step) {
        arr[i] += (rng() - 0.5) * 1e-7;
      }
    };
    AudioBuffer.prototype.getChannelData = maskNative(function(channel) {
      const data = origGetChannelData.apply(this, arguments);
      if (!patchedAudioBuffers.has(this)) {
        patchedAudioBuffers.add(this);
        applyAudioNoise(data, channel, 0);
      }
      return data;
    }, 'getChannelData');
    if (AudioBuffer.prototype.copyFromChannel) {
      const origCopyFrom = AudioBuffer.prototype.copyFromChannel;
      AudioBuffer.prototype.copyFromChannel = maskNative(function(dest, channelNumber, bufferOffset) {
        origCopyFrom.apply(this, arguments);
        if (!patchedAudioBuffers.has(this) && dest && dest.length) {
          applyAudioNoise(dest, channelNumber || 0, bufferOffset || 0);
        }
      }, 'copyFromChannel');
    }
    if (window.AnalyserNode && AnalyserNode.prototype) {
      const origFloatFreq = AnalyserNode.prototype.getFloatFrequencyData;
      if (origFloatFreq) {
        AnalyserNode.prototype.getFloatFrequencyData = maskNative(function(arr) {
          origFloatFreq.apply(this, arguments);
          if (arr && arr.length) applyAudioNoise(arr, 7, arr.length);
        }, 'getFloatFrequencyData');
      }
      const origFloatTime = AnalyserNode.prototype.getFloatTimeDomainData;
      if (origFloatTime) {
        AnalyserNode.prototype.getFloatTimeDomainData = maskNative(function(arr) {
          origFloatTime.apply(this, arguments);
          if (arr && arr.length) applyAudioNoise(arr, 11, arr.length);
        }, 'getFloatTimeDomainData');
      }
    }
  }

  // 6. ClientRects & Range & SVG geometry consistent subtle deterministic noise
  if ((!FP.clientRects || FP.clientRects.mode === 'noise') && typeof Element !== 'undefined') {
    const jitter = (createRng(FP.seed ^ 0x9E3779B9)() - 0.5) * 0.0001;
    const jitterRect = (r) => (!r || r.width === 0 || r.height === 0) ? r : new DOMRect(r.x, r.y, r.width + jitter, r.height + jitter);
    const origGetRect = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = maskNative(function() {
      return jitterRect(origGetRect.apply(this, arguments));
    }, 'getBoundingClientRect');
    if (Element.prototype.getClientRects) {
      const origElRects = Element.prototype.getClientRects;
      Element.prototype.getClientRects = maskNative(function() {
        const list = origElRects.apply(this, arguments);
        return list && list.length ? Array.from(list, jitterRect) : list;
      }, 'getClientRects');
    }
    if (window.Range && Range.prototype.getBoundingClientRect) {
      const origRangeRect = Range.prototype.getBoundingClientRect;
      Range.prototype.getBoundingClientRect = maskNative(function() {
        return jitterRect(origRangeRect.apply(this, arguments));
      }, 'getBoundingClientRect');
    }
    if (window.Range && Range.prototype.getClientRects) {
      const origRangeRects = Range.prototype.getClientRects;
      Range.prototype.getClientRects = maskNative(function() {
        const list = origRangeRects.apply(this, arguments);
        return list && list.length ? Array.from(list, jitterRect) : list;
      }, 'getClientRects');
    }
  }

  if ((!FP.svg || FP.svg.mode === 'noise') && window.SVGGraphicsElement && SVGGraphicsElement.prototype.getBBox) {
    const jitter = (createRng(FP.seed ^ 0x85EBCA6B)() - 0.5) * 0.0002;
    const origGetBBox = SVGGraphicsElement.prototype.getBBox;
    SVGGraphicsElement.prototype.getBBox = maskNative(function() {
      const b = origGetBBox.apply(this, arguments);
      return typeof DOMRect === 'function'
        ? new DOMRect(b.x + jitter, b.y + jitter, b.width, b.height)
        : { x: b.x + jitter, y: b.y + jitter, width: b.width, height: b.height };
    }, 'getBBox');
  }

  // 7. MediaDevices & Battery & NetworkInformation
  if (FP.media && navigator.mediaDevices && navigator.mediaDevices.enumerateDevices) {
    navigator.mediaDevices.enumerateDevices = maskNative(function() {
      const list = [];
      const rng = createRng(FP.seed ^ 0x12345);
      const makeId64 = () => {
        let s = '';
        for (let k = 0; k < 8; k++) {
          s += Math.floor(rng() * 0x100000000).toString(16).padStart(8, '0');
        }
        return s;
      };
      const mkDevice = (kind) => {
        const obj = window.MediaDeviceInfo && window.MediaDeviceInfo.prototype
          ? Object.create(window.MediaDeviceInfo.prototype)
          : {};
        const dId = makeId64();
        const gId = makeId64();
        Object.defineProperties(obj, {
          deviceId: { value: dId, enumerable: true },
          kind: { value: kind, enumerable: true },
          label: { value: '', enumerable: true },
          groupId: { value: gId, enumerable: true },
          toJSON: { value: function() { return { deviceId: dId, kind, label: '', groupId: gId }; }, enumerable: false }
        });
        return obj;
      };
      for (let i = 0; i < (FP.media.microphones ?? 1); i++) list.push(mkDevice('audioinput'));
      for (let i = 0; i < (FP.media.cameras ?? 1); i++) list.push(mkDevice('videoinput'));
      for (let i = 0; i < (FP.media.speakers ?? 1); i++) list.push(mkDevice('audiooutput'));
      return Promise.resolve(list);
    }, 'enumerateDevices');
  }

  if (FP.media && navigator.getBattery) {
    const isCharging = Boolean(FP.media.batteryCharging);
    const levelVal = Number.isFinite(Number(FP.media.batteryLevel)) ? Number(FP.media.batteryLevel) : 0.85;
    const bat = window.BatteryManager && window.BatteryManager.prototype
      ? Object.create(window.BatteryManager.prototype)
      : {};
    Object.defineProperties(bat, {
      charging: { value: isCharging, enumerable: true },
      chargingTime: { value: (isCharging && levelVal >= 1) ? 0 : (isCharging ? 1800 : Infinity), enumerable: true },
      dischargingTime: { value: isCharging ? Infinity : 14400, enumerable: true },
      level: { value: levelVal, enumerable: true },
      addEventListener: { value: maskNative(function() {}, 'addEventListener'), enumerable: false },
      removeEventListener: { value: maskNative(function() {}, 'removeEventListener'), enumerable: false }
    });
    navigator.getBattery = maskNative(function() { return Promise.resolve(bat); }, 'getBattery');
  }

  if (FP.media && navigator.connection) {
    defineProp(navigator.connection, 'rtt', () => Number(FP.media.rtt ?? 150));
    defineProp(navigator.connection, 'downlink', () => Number(FP.media.downlink ?? 5.15));
  }

  // 8. Timezone (Intl, Date.getTimezoneOffset, Date.toString, Date.toLocale*)
  if (FP.timezone && FP.timezone !== 'auto') {
    const OrigDateTimeFormat = Intl.DateTimeFormat;
    let offsetFmt = null;
    let strFmt = null;
    try {
      offsetFmt = new OrigDateTimeFormat('en-US', {
        timeZone: FP.timezone,
        year: 'numeric', month: '2-digit', day: '2-digit',
        hour: '2-digit', minute: '2-digit', second: '2-digit',
        hour12: false
      });
      strFmt = new OrigDateTimeFormat('en-US', {
        timeZone: FP.timezone,
        weekday: 'short', month: 'short', day: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
        timeZoneName: 'long'
      });
    } catch (_) {}

    if (offsetFmt && strFmt) {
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
  }

  // 9. Geolocation
  if (navigator.geolocation) {
    if (FP.geolocationMode === 'block') {
      const invokeDenied = (errCb) => {
        if (typeof errCb === 'function') {
          setTimeout(() => errCb({ code: 1, PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3, message: 'User denied Geolocation' }), 10);
        }
      };
      navigator.geolocation.getCurrentPosition = maskNative(function(_s, error) { invokeDenied(error); }, 'getCurrentPosition');
      navigator.geolocation.watchPosition = maskNative(function(_s, error) { invokeDenied(error); return 0; }, 'watchPosition');
    } else if (FP.geolocation) {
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
    const patchMeasureText = (CtxProto, origFn) => {
      CtxProto.measureText = maskNative(function(text) {
        const currentFont = this.font || '';
        const parts = currentFont.split(',');
        if (parts.length > 0) {
          const firstSeg = parts[0].trim();
          const sizeSplit = firstSeg.match(/^((?:.*?\\s)?\\d+(?:\\.\\d+)?(?:px|pt|em|rem|%)(?:\\s*\\/\\s*[\\d.]+(?:px|em|%)?)?)\\s+(.+)$/i);
          const familyToken = sizeSplit ? sizeSplit[2].replace(/['"]/g, '').trim().toLowerCase() : firstSeg.replace(/['"]/g, '').trim().toLowerCase();
          if (familyToken && !genericFonts.has(familyToken) && !allowedFonts.has(familyToken)) {
            const saved = this.font;
            try {
              const replacementPrefix = sizeSplit ? (sizeSplit[1] + ' sans-serif') : '16px sans-serif';
              this.font = [replacementPrefix, ...parts.slice(1)].join(',');
              return origFn.apply(this, arguments);
            } finally {
              this.font = saved;
            }
          }
        }
        return origFn.apply(this, arguments);
      }, 'measureText');
    };
    if (typeof CanvasRenderingContext2D !== 'undefined' && CanvasRenderingContext2D.prototype.measureText) {
      patchMeasureText(CanvasRenderingContext2D.prototype, CanvasRenderingContext2D.prototype.measureText);
    }
    if (window.OffscreenCanvasRenderingContext2D && OffscreenCanvasRenderingContext2D.prototype.measureText) {
      patchMeasureText(OffscreenCanvasRenderingContext2D.prototype, OffscreenCanvasRenderingContext2D.prototype.measureText);
    }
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
    navigator.gpu.requestAdapter = maskNative(function(opts) {
      return origRequestAdapter(opts).then((adapter) => {
        if (!adapter) return adapter;
        try {
          const vLow = String(FP.webgl.vendor).toLowerCase();
          const vendorName = vLow.includes('nvidia') ? 'nvidia'
            : vLow.includes('amd') ? 'amd'
            : vLow.includes('apple') ? 'apple'
            : 'intel';
          const archMap = { nvidia: 'ada', amd: 'rdna3', apple: 'common-3', intel: 'gen-12lp' };
          const spoofInfo = {
            vendor: vendorName,
            architecture: archMap[vendorName] || 'gen-12lp',
            device: '',
            description: FP.webgl.renderer || ''
          };
          if (adapter.info) {
            defineProp(adapter, 'info', () => spoofInfo, false);
          }
          if (typeof adapter.requestAdapterInfo === 'function') {
            adapter.requestAdapterInfo = maskNative(function() { return Promise.resolve(spoofInfo); }, 'requestAdapterInfo');
          }
        } catch (_) {}
        return adapter;
      });
    }, 'requestAdapter');
  }

  if (FP.screen && Number(FP.screen.width) > 0) {
    if (window.outerWidth === 0 || (FP.mobile && window.outerWidth > Number(FP.screen.width))) {
      defineProp(window, 'outerWidth', () => Number(FP.screen.availWidth || FP.screen.width));
    }
    if (window.outerHeight === 0 || (FP.mobile && window.outerHeight > Number(FP.screen.height))) {
      defineProp(window, 'outerHeight', () => Number(FP.screen.availHeight || FP.screen.height));
    }
  }

  // 12. WebRTC LAN / mDNS IP leak guard (events, SDP descriptors & webkitRTCPeerConnection)
  if ((!FP.webrtc || FP.webrtc.mode !== 'real') && typeof window.RTCPeerConnection === 'function') {
    const isPrivateCandidate = (candStr) => {
      if (!candStr) return false;
      if (/\\.local\\b/i.test(candStr) || /\\btyp host\\b/i.test(candStr)) return true;
      return /\\b(10\\.\\d+\\.\\d+\\.\\d+|192\\.168\\.\\d+\\.\\d+|172\\.(1[6-9]|2\\d|3[01])\\.\\d+\\.\\d+|127\\.\\d+\\.\\d+\\.\\d+|169\\.254\\.\\d+\\.\\d+)\\b/.test(candStr);
    };
    const scrubSdp = (sdp) => {
      if (typeof sdp !== 'string' || !sdp) return sdp;
      return sdp.split('\\r\\n').filter(line => !line.startsWith('a=candidate:') || !isPrivateCandidate(line)).join('\\r\\n');
    };
    const wrapDesc = (desc) => {
      if (!desc || typeof desc.sdp !== 'string') return desc;
      const cleanSdp = scrubSdp(desc.sdp);
      try {
        return new RTCSessionDescription({ type: desc.type, sdp: cleanSdp });
      } catch {
        return { type: desc.type, sdp: cleanSdp };
      }
    };
    const OrigRTC = window.RTCPeerConnection;
    const WrappedRTC = maskNative(new Proxy(OrigRTC, {
      construct(target, args, newTarget) {
        const pc = Reflect.construct(target, args, newTarget);
        const origAdd = pc.addEventListener.bind(pc);
        const origRemove = pc.removeEventListener.bind(pc);
        const listenerMap = new WeakMap();
        let userOnIce = null;

        pc.addEventListener = maskNative(function(type, listener, opts) {
          if (type === 'icecandidate' && typeof listener === 'function') {
            let wrapped = listenerMap.get(listener);
            if (!wrapped) {
              wrapped = function(ev) {
                if (ev && ev.candidate && isPrivateCandidate(ev.candidate.candidate)) return;
                return listener.call(this, ev);
              };
              listenerMap.set(listener, wrapped);
            }
            return origAdd(type, wrapped, opts);
          }
          return origAdd(type, listener, opts);
        }, 'addEventListener');

        pc.removeEventListener = maskNative(function(type, listener, opts) {
          const actual = (type === 'icecandidate' && listener && listenerMap.get(listener)) || listener;
          return origRemove(type, actual, opts);
        }, 'removeEventListener');

        // Register once so repeated assignments to pc.onicecandidate never duplicate handlers
        origAdd('icecandidate', (ev) => {
          if (typeof userOnIce !== 'function') return;
          if (ev && ev.candidate && isPrivateCandidate(ev.candidate.candidate)) return;
          userOnIce.call(pc, ev);
        });

        try {
          Object.defineProperty(pc, 'onicecandidate', {
            configurable: true,
            enumerable: true,
            get() { return userOnIce; },
            set(fn) { userOnIce = fn; }
          });
          for (const prop of ['localDescription', 'currentLocalDescription', 'pendingLocalDescription']) {
            const origD = Object.getOwnPropertyDescriptor(OrigRTC.prototype, prop);
            if (origD && origD.get) {
              Object.defineProperty(pc, prop, {
                configurable: true,
                get() { return wrapDesc(origD.get.call(pc)); }
              });
            }
          }
          if (typeof pc.createOffer === 'function') {
            const origOffer = pc.createOffer.bind(pc);
            pc.createOffer = maskNative(function(...oArgs) {
              return origOffer(...oArgs).then(wrapDesc);
            }, 'createOffer');
          }
          if (typeof pc.createAnswer === 'function') {
            const origAnswer = pc.createAnswer.bind(pc);
            pc.createAnswer = maskNative(function(...aArgs) {
              return origAnswer(...aArgs).then(wrapDesc);
            }, 'createAnswer');
          }
        } catch (_) {}
        return pc;
      }
    }), 'RTCPeerConnection');
    window.RTCPeerConnection = WrappedRTC;
    if ('webkitRTCPeerConnection' in window) {
      window.webkitRTCPeerConnection = WrappedRTC;
    }
  }

  // 13. Permissions API consistency
  if (navigator.permissions && typeof navigator.permissions.query === 'function' && typeof Notification !== 'undefined') {
    const origQuery = navigator.permissions.query.bind(navigator.permissions);
    navigator.permissions.query = maskNative(function(desc) {
      if (desc && desc.name === 'notifications') {
        const mapped = Notification.permission === 'default' ? 'prompt' : Notification.permission;
        return Promise.resolve({ state: mapped, onchange: null });
      }
      return origQuery(desc);
    }, 'query');
  }

  // 14. SpeechSynthesis voices OS-coherent masking
  if (window.speechSynthesis && typeof window.speechSynthesis.getVoices === 'function') {
    const lang = (FP.languages && FP.languages[0]) || FP.locale || 'en-US';
    const osKey = String(FP.osPreset || '');
    const baseLang = lang.split('-')[0].toLowerCase();
    const mkVoice = (name, vLang, localService) => {
      const obj = window.SpeechSynthesisVoice && window.SpeechSynthesisVoice.prototype
        ? Object.create(window.SpeechSynthesisVoice.prototype)
        : {};
      return Object.freeze(Object.assign(obj, { name, lang: vLang, localService, default: true, voiceURI: name }));
    };
    const spoofVoices = osKey.startsWith('macos')
      ? [mkVoice(baseLang === 'en' ? 'Samantha' : ('Siri (' + lang + ')'), lang, true)]
      : osKey.startsWith('android')
        ? [mkVoice('Google (' + lang + ')', lang, false)]
        : osKey.startsWith('linux')
          ? []
          : [mkVoice(baseLang === 'en' ? 'Microsoft David - English (United States)' : ('Microsoft Voice (' + lang + ')'), lang, true)];
    window.speechSynthesis.getVoices = maskNative(function() {
      return spoofVoices;
    }, 'getVoices');
  }

  // 15. Blob Web Worker navigator/timezone/toString parity (resilient to immediate URL.revokeObjectURL)
  if (typeof window.Worker === 'function') {
    const blobSourceMap = new Map();
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const origCreateObjUrl = URL.createObjectURL.bind(URL);
      const origRevokeObjUrl = typeof URL.revokeObjectURL === 'function' ? URL.revokeObjectURL.bind(URL) : null;
      URL.createObjectURL = maskNative(function(obj) {
        const res = origCreateObjUrl(obj);
        if (obj && typeof obj.text === 'function' && (obj.size || 0) <= 512 * 1024) {
          blobSourceMap.set(res, obj);
          if (blobSourceMap.size > 50) {
            const oldest = blobSourceMap.keys().next().value;
            if (oldest !== undefined) blobSourceMap.delete(oldest);
          }
        }
        return res;
      }, 'createObjectURL');
      if (origRevokeObjUrl) {
        URL.revokeObjectURL = maskNative(function(u) {
          // Retain cached blob reference briefly for immediate Worker(url); revoke(url); patterns
          setTimeout(() => blobSourceMap.delete(u), 2000);
          return origRevokeObjUrl(u);
        }, 'revokeObjectURL');
      }
    }

    const OrigWorker = window.Worker;
    const workerShim = '(' + function(cfg) {
      try {
        var origToStr = Function.prototype.toString;
        var wMasked = new WeakMap();
        var mkNative = function(fn, n) { if (typeof fn === 'function') wMasked.set(fn, 'function ' + (n || fn.name || '') + '() { [native code] }'); return fn; };
        var pToStr = ({ toString: function() { return wMasked.has(this) ? wMasked.get(this) : origToStr.apply(this, arguments); } }).toString;
        wMasked.set(pToStr, 'function toString() { [native code] }');
        Function.prototype.toString = pToStr;

        var np = self.Navigator ? self.Navigator.prototype : self.navigator;
        var def = function(o, k, val) {
          try { Object.defineProperty(o, k, { get: mkNative(function() { return val; }, 'get ' + k), configurable: true }); } catch (_) {}
        };
        def(np, 'webdriver', false);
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
          var oFmt = new OrigDTF('en-US', { timeZone: cfg.tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
          self.Intl.DateTimeFormat = mkNative(new Proxy(OrigDTF, {
            apply: function(t, a, args) {
              var opts = Object.assign({}, args[1] || {});
              if (!opts.timeZone) opts.timeZone = cfg.tz;
              return Reflect.apply(t, a, [args[0] || cfg.locale, opts]);
            },
            construct: function(t, args, nt) {
              var opts = Object.assign({}, args[1] || {});
              if (!opts.timeZone) opts.timeZone = cfg.tz;
              return Reflect.construct(t, [args[0] || cfg.locale, opts], nt);
            }
          }), 'DateTimeFormat');
          Date.prototype.getTimezoneOffset = mkNative(function() {
            if (isNaN(this.getTime())) return NaN;
            var ps = {};
            var arr = oFmt.formatToParts(this);
            for (var i = 0; i < arr.length; i++) ps[arr[i].type] = arr[i].value;
            var h = ps.hour === '24' ? 0 : Number(ps.hour);
            var utc = Date.UTC(Number(ps.year), Number(ps.month) - 1, Number(ps.day), h, Number(ps.minute), Number(ps.second));
            return Math.round((Math.floor(this.getTime() / 1000) * 1000 - utc) / 60000);
          }, 'getTimezoneOffset');
        }
      } catch (_) {}
    }.toString() + ')(' + JSON.stringify({
      userAgent: FP.userAgent,
      platform: FP.platform,
      hw: Number(FP.hardware?.hardwareConcurrency || 8),
      mem: Math.min(8, Number(FP.hardware?.deviceMemory || 8)),
      langs: FP.languages || ['en-US', 'en'],
      locale: FP.locale || 'en-US',
      tz: FP.timezone || ''
    }) + ');\\n';
    window.Worker = maskNative(new Proxy(OrigWorker, {
      construct(target, args, newTarget) {
        try {
          const rawUrl = String(args[0] || '');
          const opts = args[1];
          if (rawUrl.startsWith('blob:') && (!opts || opts.type !== 'module')) {
            const cachedBlob = blobSourceMap.get(rawUrl);
            const bootstrapParts = [workerShim];
            if (cachedBlob) {
              const wrBlob = new Blob([...bootstrapParts, 'importScripts(' + JSON.stringify(rawUrl) + ');'], { type: 'application/javascript' });
              const wrUrl = URL.createObjectURL(wrBlob);
              const w = Reflect.construct(target, [wrUrl, opts], newTarget);
              setTimeout(() => { try { URL.revokeObjectURL(wrUrl); } catch (_) {} }, 1000);
              return w;
            }
            const wrappedBlob = new Blob([workerShim + 'importScripts(' + JSON.stringify(rawUrl) + ');'], { type: 'application/javascript' });
            const wrappedUrl = URL.createObjectURL(wrappedBlob);
            const w = Reflect.construct(target, [wrappedUrl, opts], newTarget);
            setTimeout(() => { try { URL.revokeObjectURL(wrappedUrl); } catch (_) {} }, 1000);
            return w;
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
    const brands = Array.isArray(fp.userAgentData.brands) ? fp.userAgentData.brands : [];
    const fullVer = fp.userAgentData.fullVersion || ((fp.userAgent?.match(/Chrome\/([\d.]+)/) || [])[1]) || '';
    if (brands.length) {
      const chUa = brands.map(b => `"${b.brand}";v="${b.version}"`).join(', ');
      httpsHeaders.push({ header: 'Sec-CH-UA', operation: 'set', value: chUa });
      const chFull = brands.map(b => {
        const v = (b.brand === 'Google Chrome' || b.brand === 'Chromium') && fullVer ? fullVer : `${b.version}.0.0.0`;
        return `"${b.brand}";v="${v}"`;
      }).join(', ');
      httpsHeaders.push({ header: 'Sec-CH-UA-Full-Version-List', operation: 'set', value: chFull });
    }
    httpsHeaders.push({ header: 'Sec-CH-UA-Mobile', operation: 'set', value: fp.userAgentData.mobile ? '?1' : '?0' });
    if (fp.userAgentData.platform) {
      httpsHeaders.push({ header: 'Sec-CH-UA-Platform', operation: 'set', value: `"${fp.userAgentData.platform}"` });
    }
    if (fp.userAgentData.platformVersion) {
      httpsHeaders.push({ header: 'Sec-CH-UA-Platform-Version', operation: 'set', value: `"${fp.userAgentData.platformVersion}"` });
    }
    if (fp.userAgentData.architecture) {
      httpsHeaders.push({ header: 'Sec-CH-UA-Arch', operation: 'set', value: `"${fp.userAgentData.architecture}"` });
    }
    if (fp.userAgentData.bitness) {
      httpsHeaders.push({ header: 'Sec-CH-UA-Bitness', operation: 'set', value: `"${fp.userAgentData.bitness}"` });
    }
    if (fp.userAgentData.model !== undefined) {
      httpsHeaders.push({ header: 'Sec-CH-UA-Model', operation: 'set', value: `"${fp.userAgentData.model}"` });
    }
  }
  const rules = [];
  const resourceTypes = [
    'main_frame', 'sub_frame', 'xmlhttprequest', 'script', 'image',
    'font', 'stylesheet', 'media', 'websocket', 'ping', 'object', 'csp_report', 'other'
  ];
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

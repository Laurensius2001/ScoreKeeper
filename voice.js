(() => {
  'use strict';

  let audioCtx = null;
  let recognition = null;
  let listening = false;
  let standbyDesired = false;
  let armed = false;
  let armedTimer = null;
  let restartTimer = null;
  let ttsResumeTimer = null;
  let ttsActive = false;
  let permissionBlocked = false;
  let lastStartAt = 0;
  let hadResultThisRun = false;
  let consecutiveQuickEnds = 0;
  let lastProcessedText = '';
  let lastProcessedAt = 0;
  let activeConfig = null;
  let visibilityBound = false;
  let permCheckPending = false;

  const JOKOWI_AUDIO_SRC = 'jokowi-saya-akan-lawan.mp3';
  const ARMED_TIMEOUT_MS = 12000;
  const WAKE_REGEX = /\b(?:(?:oke|ok|okey|okay|okeh)\s+(?:min|admin|mind)|okemin)\b/;
  const CANCEL_REGEX = /^(?:batal|cancel|berhenti|stop|tutup)$/;
  let jokowiAudio = null;
  let audioFallbackTimer = null;
  let activeUtterance = null;
  let announceSeqId = 0;
  let ttsStartTimer = null;

  function isFileOrigin() {
    return typeof window !== 'undefined' && window.location && window.location.protocol === 'file:';
  }

  function ensureAudioContext() {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') {
      audioCtx.resume().catch(() => {});
    }
    return audioCtx;
  }

  function playHihuuuEffect(ctx) {
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(580, now);
      osc.frequency.linearRampToValueAtTime(760, now + 0.1);
      osc.frequency.exponentialRampToValueAtTime(320, now + 0.52);

      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.18, now + 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.55);

      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.56);
    } catch (e) {}
  }

  function playWakeTone(ctx) {
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(520, now);
      osc.frequency.setValueAtTime(780, now + 0.08);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.11, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.19);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.2);
    } catch (e) {}
  }

  function playConfirmTone(ctx) {
    if (!ctx) return;
    try {
      const now = ctx.currentTime;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(660, now);
      osc.frequency.setValueAtTime(880, now + 0.06);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(0.1, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.16);
    } catch (e) {}
  }

  function pauseForTts() {
    clearTimeout(ttsResumeTimer);
    ttsActive = true;
    if (recognition && listening) {
      try { recognition.abort(); } catch (e) {}
      listening = false;
      emitState();
    }
  }

  function resumeAfterTts() {
    clearTimeout(ttsResumeTimer);
    ttsResumeTimer = setTimeout(() => {
      ttsActive = false;
      if (standbyDesired && !listening && !permissionBlocked && document.visibilityState !== 'hidden') {
        scheduleRestart(150);
      }
    }, 450);
  }

  function preloadJokowiAudio() {
    if (typeof Audio !== 'function') return;
    try {
      if (!jokowiAudio) {
        jokowiAudio = new Audio(JOKOWI_AUDIO_SRC);
        jokowiAudio.preload = 'auto';
      }
    } catch (e) {}
  }

  function stopOngoingAudio() {
    clearTimeout(ttsStartTimer);
    clearTimeout(audioFallbackTimer);
    audioFallbackTimer = null;
    if (jokowiAudio) {
      try {
        jokowiAudio.onended = null;
        jokowiAudio.onerror = null;
        jokowiAudio.pause();
        jokowiAudio.currentTime = 0;
      } catch (e) {}
    }
  }

  function playJokowiAudio(ctx, seqId) {
    if (seqId !== announceSeqId) return false;
    if (typeof Audio !== 'function') {
      playHihuuuEffect(ctx);
      resumeAfterTts();
      return false;
    }
    try {
      preloadJokowiAudio();
      let finished = false;
      const handleDone = () => {
        if (finished) return;
        finished = true;
        clearTimeout(audioFallbackTimer);
        audioFallbackTimer = null;
        if (seqId === announceSeqId) resumeAfterTts();
      };
      jokowiAudio.onended = handleDone;
      jokowiAudio.onerror = () => {
        handleDone();
        if (seqId === announceSeqId) playHihuuuEffect(ctx);
      };
      try {
        jokowiAudio.pause();
        jokowiAudio.currentTime = 0;
      } catch (e) {}
      clearTimeout(audioFallbackTimer);
      audioFallbackTimer = setTimeout(handleDone, 8000);
      const p = jokowiAudio.play();
      if (p && typeof p.catch === 'function') {
        p.catch(() => {
          handleDone();
          if (seqId === announceSeqId) playHihuuuEffect(ctx);
        });
      }
      return true;
    } catch (e) {
      if (seqId === announceSeqId) resumeAfterTts();
      playHihuuuEffect(ctx);
      return false;
    }
  }

  function pickIndonesianMaleVoice() {
    if (!('speechSynthesis' in window) || !window.speechSynthesis.getVoices) {
      return { voice: null, isKnownMale: false };
    }
    const voices = window.speechSynthesis.getVoices() || [];
    const idVoices = voices.filter(v => v.lang && v.lang.toLowerCase().startsWith('id'));
    if (!idVoices.length) return { voice: null, isKnownMale: false };

    const maleRe = /\b(ardi|andika|arif|budi|dimas|eko|fajar|hendra|indra|joko|rizky|seto|wawan|male|pria|laki|man)\b/i;
    const femaleRe = /\b(gadis|siti|putri|ayu|dewi|female|wanita|perempuan|woman)\b/i;

    let best = null;
    let bestScore = -999;
    idVoices.forEach(v => {
      const name = String(v.name || '');
      let score = 0;
      if (maleRe.test(name)) score += 10;
      if (femaleRe.test(name)) score -= 10;
      if (/natural|online/i.test(name)) score += 2;
      if (score > bestScore) {
        bestScore = score;
        best = v;
      }
    });
    return { voice: best, isKnownMale: bestScore >= 10 };
  }

  function speakSequence(chunks, ctx, withEffect) {
    const list = (Array.isArray(chunks) ? chunks : [chunks]).map(s => String(s || '').trim()).filter(Boolean);
    announceSeqId += 1;
    const seqId = announceSeqId;
    stopOngoingAudio();
    if (withEffect) preloadJokowiAudio();

    if ('speechSynthesis' in window && typeof SpeechSynthesisUtterance === 'function' && list.length > 0) {
      try {
        pauseForTts();
        const synth = window.speechSynthesis;
        const wasBusy = Boolean(synth.speaking || synth.pending);
        if (wasBusy) synth.cancel();

        const finishAll = () => {
          if (seqId !== announceSeqId) return;
          activeUtterance = null;
          if (!withEffect) {
            resumeAfterTts();
            return;
          }
          const waitUntilSilent = (tries) => {
            if (seqId !== announceSeqId) return;
            if ((synth.speaking || synth.pending) && tries < 25) {
              setTimeout(() => waitUntilSilent(tries + 1), 80);
              return;
            }
            playJokowiAudio(ctx, seqId);
          };
          waitUntilSilent(0);
        };

        const speakChunk = (idx) => {
          if (seqId !== announceSeqId) return;
          if (idx >= list.length) {
            finishAll();
            return;
          }
          const chunkText = list[idx];
          const u = new SpeechSynthesisUtterance(chunkText);
          activeUtterance = u;
          u.lang = 'id-ID';
          u.rate = 0.98;

          const picked = pickIndonesianMaleVoice();
          if (picked.voice) u.voice = picked.voice;
          u.pitch = picked.isKnownMale ? 0.92 : 0.72;

          let done = false;
          let watchdog = null;
          const startedAt = Date.now();
          const maxTotalWait = Math.max(15000, chunkText.length * 220);

          const clearWd = () => {
            clearTimeout(watchdog);
            watchdog = null;
          };

          const checkWatchdog = () => {
            if (done || seqId !== announceSeqId) return;
            if ((synth.speaking || synth.pending) && (Date.now() - startedAt) < maxTotalWait) {
              watchdog = setTimeout(checkWatchdog, 1500);
              return;
            }
            done = true;
            speakChunk(idx + 1);
          };

          u.onend = () => {
            if (done || seqId !== announceSeqId) return;
            done = true;
            clearWd();
            speakChunk(idx + 1);
          };

          u.onerror = ev => {
            if (done || seqId !== announceSeqId) return;
            done = true;
            clearWd();
            const err = ev && ev.error ? ev.error : '';
            if (err === 'canceled' || err === 'interrupted') {
              activeUtterance = null;
              resumeAfterTts();
              return;
            }
            speakChunk(idx + 1);
          };

          watchdog = setTimeout(checkWatchdog, Math.max(8000, chunkText.length * 140));
          synth.speak(u);
        };

        if (wasBusy) {
          ttsStartTimer = setTimeout(() => speakChunk(0), 70);
        } else {
          speakChunk(0);
        }
        return;
      } catch (e) {
        activeUtterance = null;
        resumeAfterTts();
      }
    }

    if (withEffect) {
      pauseForTts();
      playJokowiAudio(ctx, seqId);
    }
  }

  function announceHighestScorer({ names, totals, hasAnyScore, manualTrigger, onToast }) {
    const hi = Math.max(...totals);
    const lo = Math.min(...totals);
    const ctx = ensureAudioContext();

    if (!hasAnyScore) {
      if (manualTrigger) {
        if (onToast) onToast('Skor masih kosong');
        speakSequence(['Skor masih kosong'], ctx, false);
      }
      return false;
    }

    const playerPhrases = names.map((name, j) => {
      const clean = name.trim() || ('Player ' + (j + 1));
      const total = totals[j];
      const numText = total < 0 ? 'minus ' + Math.abs(total) : String(total);
      return `${clean}, skor ${numText}.`;
    });

    if (hi === lo) {
      if (manualTrigger) {
        if (onToast) onToast(`Semua seri (${hi})`);
        speakSequence(['Hasil skor akhir.', ...playerPhrases, 'Semua seri.'], ctx, false);
      }
      return false;
    }

    const leaders = names
      .map((name, j) => ({ name: name.trim() || ('Player ' + (j + 1)), total: totals[j] }))
      .filter(p => p.total === hi)
      .map(p => p.name);
    const leaderText = leaders.join(' dan ');

    if (onToast) onToast(`Skor tertinggi: ${leaderText} (${hi})`);
    speakSequence(
      ['Hasil skor akhir.', ...playerPhrases, `Skor paling tinggi, ${leaderText}.`],
      ctx,
      true
    );
    return true;
  }

  function convertIndonesianWordsToTokens(rawText) {
    const cleaned = String(rawText || '')
      .toLowerCase()
      .replace(/[,.;:!?/\\()\[\]]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) return [];

    const units = {
      nol: 0, kosong: 0,
      satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5,
      enam: 6, tujuh: 7, delapan: 8, sembilan: 9,
      sepuluh: 10, sebelas: 11, seratus: 100, seribu: 1000
    };
    const signWords = new Set(['minus', 'min', 'negatif']);
    const rawTokens = cleaned.split(' ');
    const out = [];
    let i = 0;

    while (i < rawTokens.length) {
      let sign = 1;
      let hasSign = false;
      if (signWords.has(rawTokens[i]) && i + 1 < rawTokens.length) {
        const nextTok = rawTokens[i + 1];
        if (/^-?\d+$/.test(nextTok) || units[nextTok] !== undefined) {
          sign = -1;
          hasSign = true;
          i++;
        }
      }

      const tok = rawTokens[i];
      if (/^-?\d+$/.test(tok)) {
        out.push(String(sign * Number(tok)));
        i++;
        continue;
      }

      if (units[tok] !== undefined) {
        let total = 0;
        let current = 0;
        let hasOnes = false;
        let consumed = false;

        while (i < rawTokens.length) {
          const w = rawTokens[i];
          if (w === 'nol' || w === 'kosong') {
            if (consumed) break;
            total = 0;
            i++;
            consumed = true;
            break;
          } else if (w === 'sepuluh' || w === 'sebelas') {
            if (current > 0 || hasOnes || (total > 0 && total < 100)) break;
            current = units[w];
            hasOnes = true;
            i++;
            consumed = true;
          } else if (w === 'seratus') {
            if (current > 0 || hasOnes || (total > 0 && total < 1000)) break;
            total += 100;
            i++;
            consumed = true;
          } else if (w === 'seribu') {
            if (current > 0 || hasOnes || total > 0) break;
            total += 1000;
            i++;
            consumed = true;
          } else if (units[w] !== undefined && units[w] >= 1 && units[w] <= 9) {
            if (hasOnes) break;
            if (current === 0) {
              current = units[w];
              i++;
              consumed = true;
            } else if (current >= 20 && current % 10 === 0) {
              current += units[w];
              hasOnes = true;
              i++;
              consumed = true;
            } else {
              break;
            }
          } else if (w === 'belas') {
            if (current >= 1 && current <= 9 && !hasOnes) {
              current += 10;
              hasOnes = true;
              i++;
              consumed = true;
            } else break;
          } else if (w === 'puluh') {
            if (current >= 1 && current <= 9 && !hasOnes) {
              current *= 10;
              i++;
              consumed = true;
            } else break;
          } else if (w === 'ratus') {
            if (current >= 1 && current <= 9 && !hasOnes) {
              total += current * 100;
              current = 0;
              i++;
              consumed = true;
            } else break;
          } else if (w === 'ribu') {
            if (current >= 1 && current <= 999) {
              total += current * 1000;
              current = 0;
              hasOnes = false;
              i++;
              consumed = true;
            } else break;
          } else {
            break;
          }
        }
        out.push(String(sign * (total + current)));
        continue;
      }

      if (hasSign) out.push(rawTokens[i - 1]);
      out.push(tok);
      i++;
    }
    return out;
  }

  function editDistance(a, b) {
    const m = a.length, n = b.length;
    const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
    for (let i = 0; i <= m; i++) dp[i][0] = i;
    for (let j = 0; j <= n; j++) dp[0][j] = j;
    for (let i = 1; i <= m; i++) {
      for (let j = 1; j <= n; j++) {
        dp[i][j] = Math.min(
          dp[i - 1][j] + 1,
          dp[i][j - 1] + 1,
          dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)
        );
      }
    }
    return dp[m][n];
  }

  function phoneticNorm(s) {
    return String(s || '')
      .toLowerCase()
      .replace(/au/g, 'o')
      .replace(/oe/g, 'u')
      .replace(/ph/g, 'f')
      .replace(/th/g, 't')
      .replace(/dh/g, 'd')
      .replace(/kh/g, 'k')
      .replace(/sy/g, 's')
      .replace(/y/g, 'i')
      .replace(/(.)\1+/g, '$1');
  }

  function matchPlayerColumn(phrase, names) {
    const clean = phrase.trim().toLowerCase();
    if (!clean) return -1;
    const normNames = names.map(n => n.trim().toLowerCase());

    const exactIdx = normNames.indexOf(clean);
    if (exactIdx !== -1) return exactIdx;

    if (/^-?\d+$/.test(clean)) return -1;

    const cleanPhon = phoneticNorm(clean);
    let bestIdx = -1;
    let bestScore = Infinity;
    normNames.forEach((nm, idx) => {
      if (!nm || /^-?\d+$/.test(nm)) return;
      if (clean.includes(' ') !== nm.includes(' ')) return;
      if (clean.length >= 3 && nm.length >= 3 && (nm.startsWith(clean) || clean.startsWith(nm))) {
        const diff = Math.abs(nm.length - clean.length);
        if (diff < bestScore) {
          bestScore = diff;
          bestIdx = idx;
        }
        return;
      }
      const dist = editDistance(clean, nm);
      const maxDist = nm.length >= 5 ? 2 : (nm.length >= 3 ? 1 : 0);
      if (dist <= maxDist && dist + 0.5 < bestScore) {
        bestScore = dist + 0.5;
        bestIdx = idx;
        return;
      }
      if (cleanPhon.length >= 3) {
        const nmPhon = phoneticNorm(nm);
        if (nmPhon === cleanPhon) {
          if (0.75 < bestScore) {
            bestScore = 0.75;
            bestIdx = idx;
          }
        } else if (nmPhon.length >= 3 && (nmPhon.startsWith(cleanPhon) || cleanPhon.startsWith(nmPhon))) {
          const score = 1.25 + Math.abs(nmPhon.length - cleanPhon.length) * 0.1;
          if (score < bestScore) {
            bestScore = score;
            bestIdx = idx;
          }
        }
      }
    });
    return bestIdx;
  }

  function parseVoiceScoreCommand(transcript, names) {
    const tokens = convertIndonesianWordsToTokens(transcript);
    const fillers = new Set([
      'poin', 'point', 'skor', 'score', 'skornya', 'poinnya',
      'nilai', 'nilainya', 'angka', 'angkanya',
      'dapat', 'dapet', 'dapatnya', 'jadi', 'adalah', 'sama', 'dan',
      'untuk', 'ke', 'nya', 'itu', 'sebesar', 'sebanyak',
      'isi', 'isikan', 'kasih', 'masukin', 'masukkan'
    ]);

    const items = [];
    let i = 0;
    while (i < tokens.length) {
      const tok = tokens[i];
      if (/^-?\d+$/.test(tok)) {
        const val = Number(tok);
        if (Number.isSafeInteger(val) && Math.abs(val) <= 999999999) {
          items.push({ type: 'num', val });
        }
        i++;
        continue;
      }

      let matchedCol = -1;
      let consumedWords = 1;
      for (let span = Math.min(3, tokens.length - i); span >= 1; span--) {
        const slice = tokens.slice(i, i + span);
        if (span === 1 && fillers.has(slice[0])) break;
        if (span >= 2 && slice.some(t => /^-?\d+$/.test(t) || fillers.has(t))) continue;
        const col = matchPlayerColumn(slice.join(' '), names);
        if (col !== -1) {
          matchedCol = col;
          consumedWords = span;
          break;
        }
      }

      if (matchedCol !== -1) {
        items.push({ type: 'name', col: matchedCol });
        i += consumedWords;
        continue;
      }

      if (!fillers.has(tok)) {
        items.push({ type: 'unknown', text: tok });
      }
      i++;
    }

    let forwardCount = 0;
    let backwardCount = 0;
    for (let k = 0; k < items.length - 1; k++) {
      if (items[k].type === 'name' && items[k + 1].type === 'num') forwardCount++;
      if (items[k].type === 'num' && items[k + 1].type === 'name') backwardCount++;
    }

    const usedItem = new Array(items.length).fill(false);
    const pairs = [];
    const seenCols = new Set();

    const recordPair = (col, val) => {
      if (!seenCols.has(col)) {
        seenCols.add(col);
        pairs.push({ col, val });
      } else {
        const idx = pairs.findIndex(p => p.col === col);
        if (idx !== -1) pairs[idx].val = val;
      }
    };

    const runForwardPass = () => {
      for (let k = 0; k < items.length - 1; k++) {
        if (!usedItem[k] && !usedItem[k + 1] && items[k].type === 'name' && items[k + 1].type === 'num') {
          usedItem[k] = true;
          usedItem[k + 1] = true;
          recordPair(items[k].col, items[k + 1].val);
        }
      }
    };

    const runBackwardPass = () => {
      for (let k = 0; k < items.length - 1; k++) {
        if (!usedItem[k] && !usedItem[k + 1] && items[k].type === 'num' && items[k + 1].type === 'name') {
          usedItem[k] = true;
          usedItem[k + 1] = true;
          recordPair(items[k + 1].col, items[k].val);
        }
      }
    };

    if (backwardCount > forwardCount) {
      runBackwardPass();
      runForwardPass();
    } else {
      runForwardPass();
      runBackwardPass();
    }

    const numItems = items.filter(it => it.type === 'num');
    const hasUnmatchedWord = items.some(it => it.type === 'unknown');
    const singleNumber = pairs.length === 0 && numItems.length === 1 && !hasUnmatchedWord
      ? numItems[0].val
      : null;

    return { pairs, singleNumber, tokens };
  }

  function extractWakeCommand(rawText) {
    const cleaned = String(rawText || '')
      .toLowerCase()
      .replace(/[,.;:!?/\\()\[\]]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) return { hasWake: false, command: '' };

    const m = cleaned.match(WAKE_REGEX);
    if (!m) return { hasWake: false, command: cleaned };

    const after = cleaned.slice(m.index + m[0].length).trim();
    return { hasWake: true, command: after };
  }

  function emitState() {
    if (!activeConfig || !activeConfig.onStateChange) return;
    activeConfig.onStateChange({
      listening,
      standby: standbyDesired && !permissionBlocked,
      armed,
      blocked: permissionBlocked
    });
  }

  function clearArmedTimer() {
    clearTimeout(armedTimer);
    armedTimer = null;
  }

  function disarmVoice(silent) {
    const wasArmed = armed;
    armed = false;
    clearArmedTimer();
    emitState();
    if (!silent && wasArmed && activeConfig && activeConfig.onToast) {
      activeConfig.onToast('Mode standby "Oke Min" aktif');
    }
  }

  function armVoice(fromManualClick) {
    const cfg = activeConfig;
    armed = true;
    clearArmedTimer();
    armedTimer = setTimeout(() => {
      disarmVoice(true);
    }, ARMED_TIMEOUT_MS);
    emitState();
    playWakeTone(ensureAudioContext());
    if (cfg && cfg.onToast) {
      if (fromManualClick && cfg.isActiveCell && cfg.isActiveCell()) {
        cfg.onToast(`Siap! Sebutkan poin (${cfg.getActiveColName()}) atau nama & poin...`);
      } else {
        cfg.onToast('Siap! Sebutkan nama & poin (misal: "lorens 23")...');
      }
    }
  }

  function scheduleRestart(delayMs) {
    clearTimeout(restartTimer);
    if (!standbyDesired || permissionBlocked || ttsActive || document.visibilityState === 'hidden') return;
    restartTimer = setTimeout(() => {
      if (!standbyDesired || listening || permissionBlocked || ttsActive || document.visibilityState === 'hidden') return;
      beginRecognition(true);
    }, delayMs);
  }

  function bindVisibilityOnce() {
    if (visibilityBound || typeof document === 'undefined' || !document.addEventListener) return;
    visibilityBound = true;
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        clearTimeout(restartTimer);
        if (recognition && listening) {
          try { recognition.abort(); } catch (e) {}
          listening = false;
          emitState();
        }
      } else if (standbyDesired && !listening && !permissionBlocked && !ttsActive) {
        scheduleRestart(250);
      }
    });
  }

  function handleTranscriptAlts(alts) {
    const cfg = activeConfig;
    if (!cfg || !alts || !alts.length) return;

    const wakeMatches = alts.map(a => extractWakeCommand(a)).filter(x => x.hasWake);
    if (wakeMatches.length > 0) {
      const commands = wakeMatches.map(x => x.command).filter(Boolean);
      if (commands.length === 0) {
        armVoice(false);
        return;
      }
      const applied = cfg.onResult ? cfg.onResult(commands, { hadWake: true }) : false;
      if (applied) {
        playConfirmTone(ensureAudioContext());
        disarmVoice(true);
      } else {
        armVoice(false);
      }
      return;
    }

    if (!armed) return;

    const cleanedFirst = String(alts[0] || '').toLowerCase().trim();
    if (CANCEL_REGEX.test(cleanedFirst)) {
      disarmVoice(false);
      return;
    }

    const applied = cfg.onResult ? cfg.onResult(alts, { hadWake: false }) : false;
    if (applied) {
      playConfirmTone(ensureAudioContext());
      disarmVoice(true);
    } else {
      clearArmedTimer();
      armedTimer = setTimeout(() => {
        disarmVoice(true);
      }, ARMED_TIMEOUT_MS);
    }
  }

  function beginRecognition(silentError) {
    const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Rec) {
      standbyDesired = false;
      emitState();
      if (!silentError && activeConfig && activeConfig.onToast) {
        activeConfig.onToast('Browser belum mendukung Speech-to-Text (pakai Chrome / Safari terbaru)');
      }
      return false;
    }
    if (listening) return true;

    try {
      const rec = new Rec();
      recognition = rec;
      rec.lang = 'id-ID';
      rec.interimResults = false;
      rec.maxAlternatives = 3;
      rec.continuous = !isFileOrigin();
      let nextResultIndex = 0;

      rec.onstart = () => {
        listening = true;
        permissionBlocked = false;
        hadResultThisRun = false;
        lastStartAt = Date.now();
        emitState();
      };

      rec.onresult = event => {
        if (ttsActive || !event.results) return;
        hadResultThisRun = true;
        consecutiveQuickEnds = 0;
        const startIdx = Math.max(event.resultIndex || 0, nextResultIndex);
        for (let rIdx = startIdx; rIdx < event.results.length; rIdx++) {
          const res = event.results[rIdx];
          if (!res || (res.isFinal === false)) continue;
          nextResultIndex = rIdx + 1;
          const alts = [];
          for (let k = 0; k < res.length; k++) {
            if (res[k] && res[k].transcript) alts.push(res[k].transcript);
          }
          if (!alts.length) continue;
          const sig = alts[0].trim().toLowerCase();
          const now = Date.now();
          if (sig === lastProcessedText && now - lastProcessedAt < 900) continue;
          lastProcessedText = sig;
          lastProcessedAt = now;
          handleTranscriptAlts(alts);
        }
      };

      rec.onerror = event => {
        const err = event && event.error ? event.error : '';
        if (err === 'not-allowed' || err === 'service-not-allowed') {
          permissionBlocked = true;
          standbyDesired = false;
          armed = false;
          clearArmedTimer();
          listening = false;
          emitState();
          if (!silentError && activeConfig && activeConfig.onToast) {
            activeConfig.onToast('Izin mikrofon ditolak oleh browser');
          }
        } else if (err === 'audio-capture') {
          standbyDesired = false;
          armed = false;
          clearArmedTimer();
          listening = false;
          emitState();
          if (!silentError && activeConfig && activeConfig.onToast) {
            activeConfig.onToast('Mikrofon tidak ditemukan');
          }
        }
      };

      rec.onend = () => {
        listening = false;
        if (recognition === rec) recognition = null;
        const elapsed = Date.now() - lastStartAt;
        if (hadResultThisRun || elapsed >= 2000) {
          consecutiveQuickEnds = 0;
        } else {
          consecutiveQuickEnds += 1;
        }
        if (isFileOrigin() || consecutiveQuickEnds >= 3) {
          standbyDesired = false;
          armed = false;
          clearArmedTimer();
          emitState();
          return;
        }
        emitState();
        if (standbyDesired && !permissionBlocked && !ttsActive && document.visibilityState !== 'hidden') {
          scheduleRestart(elapsed < 600 ? 900 : 350);
        }
      };

      rec.start();
      return true;
    } catch (e) {
      listening = false;
      emitState();
      if (!silentError && activeConfig && activeConfig.onToast) {
        activeConfig.onToast('Gagal mengaktifkan mikrofon');
      }
      return false;
    }
  }

  function startStandby(config, opts) {
    const options = opts || {};
    if (config) activeConfig = config;
    bindVisibilityOnce();
    if (permissionBlocked && options.silent) {
      emitState();
      return false;
    }
    if (options.silent && isFileOrigin()) {
      emitState();
      return false;
    }
    if (options.silent && typeof navigator !== 'undefined' && navigator.permissions && navigator.permissions.query) {
      if (permCheckPending) return false;
      permCheckPending = true;
      navigator.permissions.query({ name: 'microphone' }).then(status => {
        permCheckPending = false;
        if (!status) return;
        if (status.state === 'denied') {
          permissionBlocked = true;
          standbyDesired = false;
          emitState();
          return;
        }
        if (status.state === 'granted' && !listening && !ttsActive) {
          permissionBlocked = false;
          standbyDesired = true;
          emitState();
          beginRecognition(true);
        }
      }).catch(() => {
        permCheckPending = false;
      });
      emitState();
      return false;
    }
    permissionBlocked = false;
    consecutiveQuickEnds = 0;
    standbyDesired = !isFileOrigin();
    if (options.armNow) armVoice(true);
    else emitState();
    return beginRecognition(Boolean(options.silent));
  }

  function stopListening(onStateChange) {
    standbyDesired = false;
    armed = false;
    clearArmedTimer();
    clearTimeout(restartTimer);
    if (recognition) {
      try { recognition.abort(); } catch (e) {}
      recognition = null;
    }
    listening = false;
    if (onStateChange) {
      onStateChange({ listening: false, standby: false, armed: false, blocked: permissionBlocked });
    } else {
      emitState();
    }
  }

  function toggleListening(config) {
    if (config) activeConfig = config;
    const Rec = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Rec) {
      if (activeConfig && activeConfig.onToast) {
        activeConfig.onToast('Browser belum mendukung Speech-to-Text (pakai Chrome / Safari terbaru)');
      }
      return;
    }
    if (!standbyDesired || permissionBlocked || !listening) {
      startStandby(config, { silent: false, armNow: true });
      return;
    }
    if (armed) {
      disarmVoice(false);
    } else {
      armVoice(true);
    }
  }

  if ('speechSynthesis' in window && window.speechSynthesis.getVoices) {
    try { window.speechSynthesis.getVoices(); } catch (e) {}
  }

  window.SKVoice = {
    announceHighestScorer,
    convertIndonesianWordsToTokens,
    matchPlayerColumn,
    parseVoiceScoreCommand,
    extractWakeCommand,
    startStandby,
    toggleListening,
    stopListening,
    isListening: () => listening,
    isStandby: () => standbyDesired && listening && !permissionBlocked,
    isArmed: () => armed
  };
})();

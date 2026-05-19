import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  GraduationCap, User, BookOpen, Layers, Award, Sparkles, Plus, Trash2,
  ChevronRight, ChevronLeft, Edit3, Save, FileText, Copy, CheckCircle2,
  AlertCircle, Loader2, X, Wand2, ClipboardList, Calendar, Target,
  PenLine, FileEdit, BarChart3, BookMarked, Lightbulb, ScrollText, Download,
  KeyRound, Eye, EyeOff, ExternalLink, ShieldCheck
} from 'lucide-react';

// ============================================================================
// API KEY MANAGEMENT (bring-your-own-key, stored in browser localStorage)
// ============================================================================
const API_KEY_STORAGE = 'si-obe.anthropic-api-key';
const getStoredApiKey = () => {
  try { return localStorage.getItem(API_KEY_STORAGE) || ''; } catch { return ''; }
};
const saveApiKey = (key) => {
  try { localStorage.setItem(API_KEY_STORAGE, key); return true; } catch { return false; }
};
const clearApiKey = () => {
  try { localStorage.removeItem(API_KEY_STORAGE); return true; } catch { return false; }
};
const maskApiKey = (key) => {
  if (!key) return '';
  if (key.length <= 14) return key.slice(0, 4) + '••••' + key.slice(-2);
  return key.slice(0, 10) + '••••••••' + key.slice(-4);
};

// ============================================================================
// UTILITIES
// ============================================================================

const sanitizeAIOutput = (text) => {
  if (!text) return '';
  return text
    .replace(/\*\*/g, '')
    .replace(/\*/g, '')
    .replace(/—/g, '-')
    .replace(/–/g, '-')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/?p[^>]*>/gi, '\n')
    .replace(/^#+\s*/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
};

const NO_FORBIDDEN_INSTRUCTION = `ATURAN FORMAT WAJIB: Jangan gunakan simbol bintang (*), em-dash atau en-dash (— –), tag HTML seperti <br>, <p>, atau </p>, dan jangan gunakan simbol pagar (#) untuk heading. Gunakan tanda hubung biasa (-) jika perlu list. Untuk heading, cukup tulis kapital atau dengan nomor. Untuk tabel gunakan format pipe rapi: | kolom1 | kolom2 |. Bahasa: Indonesia akademik formal.`;

// Match a free-text komponen description (from AI or user input) to one of the
// dropdown options the dosen selected. Uses exact, substring, then keyword
// scoring so AI variations like "PJBL Individu" map to the proper option
// "Hasil PJBL/PBL/IBL/CBL (Individu)". Returns '' if confidence is too low.
const matchKomponenFromText = (text, options) => {
  if (!text || !Array.isArray(options) || options.length === 0) return '';
  const t = String(text).toLowerCase();
  
  let best = '';
  let bestScore = 0;
  
  for (const opt of options) {
    const o = opt.toLowerCase();
    let score = 0;
    
    if (t === o) score += 200;
    else if (t.includes(o)) score += 100;
    
    // Keyword signals - kuis, UTS, UAS first since they're most specific
    if (o === 'kuis' && /\bkuis\b|\bquiz\b/i.test(t)) score += 80;
    if (o === 'uts' && /\buts\b|tengah\s*semester|mid[\s-]?term/i.test(t)) score += 120;
    if (o === 'uas' && /\buas\b|akhir\s*semester|\bfinal\b/i.test(t)) score += 120;
    
    // Tugas: only score if "tugas" is the main word, not part of another component
    if (o === 'tugas' && /\btugas\b|assignment|pekerjaan\s+rumah|\bpr\b/i.test(t) 
        && !/partisipatif|pjbl|pbl|ibl|cbl/i.test(t)) score += 50;
    
    const hasIndividu = /\bindividu(al)?\b|\bmandiri\b|\bindividual\b/i.test(t);
    const hasKelompok = /\bkelompok\b|\btim\b|\bgroup\b|\bberkelompok\b/i.test(t);
    
    if (o.includes('partisipatif')) {
      if (/partisipa|keaktifan|aktif\s+(dalam|di|saat)|tanya\s+jawab|diskusi\s+kelas/i.test(t)) score += 40;
      if (o.includes('individu') && hasIndividu) score += 30;
      if (o.includes('kelompok') && hasKelompok) score += 30;
      if (o.includes('individu') && hasKelompok) score -= 50;
      if (o.includes('kelompok') && hasIndividu) score -= 50;
    }
    
    if (/pjbl|pbl|ibl|cbl/i.test(o)) {
      if (/\bpjbl\b|\bpbl\b|\bibl\b|\bcbl\b|projek\b|proyek\b|project[\s-]?based|case[\s-]?based|inquiry[\s-]?based|problem[\s-]?based|case\s+method|studi\s+kasus/i.test(t)) score += 60;
      if (o.includes('individu') && hasIndividu) score += 30;
      if (o.includes('kelompok') && hasKelompok) score += 30;
      if (o.includes('individu') && hasKelompok) score -= 50;
      if (o.includes('kelompok') && hasIndividu) score -= 50;
    }
    
    if (score > bestScore) {
      bestScore = score;
      best = opt;
    }
  }
  
  return bestScore >= 30 ? best : '';
};

// Try to recover an array of objects from a possibly-truncated JSON string
const recoverArrayFromBrokenJSON = (text) => {
  const objects = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  let escape = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (escape) { escape = false; continue; }
    if (c === '\\') { escape = true; continue; }
    if (c === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (c === '{') {
      if (depth === 0) start = i;
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0 && start !== -1) {
        try {
          let chunk = text.slice(start, i + 1);
          chunk = chunk.replace(/,(\s*[}\]])/g, '$1');
          objects.push(JSON.parse(chunk));
        } catch (err) { /* skip broken object */ }
        start = -1;
      }
    }
  }
  return objects;
};

const callAI = async (prompt, expectJSON = false, maxTokens = 4000) => {
  const apiKey = getStoredApiKey();
  if (!apiKey) {
    throw new Error('API key Anthropic belum disetel. Klik ikon kunci di pojok kanan atas untuk memasukkan API key Anda.');
  }

  const fullPrompt = expectJSON
    ? `${prompt}\n\nPENTING: Kembalikan HANYA JSON valid tanpa penjelasan tambahan apapun sebelum atau sesudahnya, tanpa code fence \`\`\`. Mulai respons LANGSUNG dengan karakter { atau [. Pastikan JSON ditutup dengan benar dan tidak terpotong. Jika ruang token terbatas, persingkat deskripsi tetapi pastikan JSON tetap valid dan lengkap.`
    : `${prompt}\n\n${NO_FORBIDDEN_INSTRUCTION}`;

  const response = await fetch("/api/ai", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      apiKey,
      model: "claude-sonnet-4-20250514",
      max_tokens: maxTokens,
      messages: [{ role: "user", content: fullPrompt }]
    })
  });

  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    let parsed;
    try { parsed = JSON.parse(errBody); } catch { /* not JSON */ }
    const msg = parsed?.error?.message || errBody.slice(0, 200);
    if (response.status === 401) {
      throw new Error(msg || 'API key tidak valid. Periksa kembali di pengaturan.');
    }
    throw new Error(`API error ${response.status}: ${msg}`);
  }
  
  const data = await response.json();
  
  if (data.stop_reason === 'max_tokens') {
    console.warn('AI response was truncated due to max_tokens limit. Will attempt recovery.');
  }
  
  const text = data.content
    .map(c => c.type === 'text' ? c.text : '')
    .filter(Boolean)
    .join('\n');
  
  if (expectJSON) {
    let cleaned = text.replace(/```json/gi, '').replace(/```/g, '').trim();
    
    const idxBrace = cleaned.indexOf('{');
    const idxBracket = cleaned.indexOf('[');
    let firstIdx = -1;
    if (idxBrace === -1 && idxBracket === -1) firstIdx = -1;
    else if (idxBrace === -1) firstIdx = idxBracket;
    else if (idxBracket === -1) firstIdx = idxBrace;
    else firstIdx = Math.min(idxBrace, idxBracket);
    
    if (firstIdx > 0) cleaned = cleaned.slice(firstIdx);
    
    const startsWithArray = cleaned[0] === '[';
    const lastIdx = startsWithArray ? cleaned.lastIndexOf(']') : cleaned.lastIndexOf('}');
    if (lastIdx !== -1) cleaned = cleaned.slice(0, lastIdx + 1);
    
    // Remove trailing commas before } or ]
    cleaned = cleaned.replace(/,(\s*[}\]])/g, '$1');
    
    try {
      return JSON.parse(cleaned);
    } catch (e) {
      console.error('Initial JSON parse failed:', e.message);
      console.error('Trying recovery. Text first 300 chars:', cleaned.slice(0, 300));
      
      // Recovery 1: try to extract individual objects from a broken array
      const recovered = recoverArrayFromBrokenJSON(text);
      if (recovered.length > 0) {
        console.warn(`Recovered ${recovered.length} object(s) from broken JSON`);
        return recovered;
      }
      
      // Recovery 2: if it looks like a truncated array, try closing it
      if (startsWithArray) {
        // Find last complete object close, then add ]
        const lastCompleteObj = cleaned.lastIndexOf('}');
        if (lastCompleteObj > 0) {
          let attempt = cleaned.slice(0, lastCompleteObj + 1).replace(/,$/, '') + ']';
          attempt = attempt.replace(/,(\s*[}\]])/g, '$1');
          try {
            return JSON.parse(attempt);
          } catch (e2) { /* continue */ }
        }
      }
      
      throw new Error('Format respons AI tidak valid atau terpotong. Silakan coba lagi (Buka konsol untuk detail)');
    }
  }
  
  return sanitizeAIOutput(text);
};

// Normalize various shapes the AI might return into a flat array of objects
const ensureArray = (result) => {
  if (Array.isArray(result)) return result;
  if (!result || typeof result !== 'object') return [];
  // Look for an array property
  const candidateKeys = ['data', 'items', 'list', 'result', 'results', 'subCPMK', 'subCPMKs', 
    'sub_cpmks', 'subcpmks', 'cpmk', 'cpmkList', 'cpmks', 'rencana', 'komponen', 'rps'];
  for (const k of candidateKeys) {
    if (Array.isArray(result[k])) return result[k];
  }
  // Fallback: take first array value found
  for (const v of Object.values(result)) {
    if (Array.isArray(v)) return v;
  }
  // If object has fields that look like a single record, wrap it
  return [result];
};

const escapeHTML = (s) => String(s)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;');

// Build Word-friendly HTML body. Uses <p>, <h1-3>, and proper <table> with
// border attribute and inline styles - structures Word's paste filter respects.
const buildWordBodyHTML = (text, title = '') => {
  if (!text) return '';
  const lines = text.split('\n');
  let body = '';
  
  if (title) {
    body += `<h1 style="font-family:Calibri,sans-serif;color:#064e3b;font-size:18pt;margin:0 0 14pt 0;padding-bottom:6pt;border-bottom:2.25pt solid #064e3b;">${escapeHTML(title)}</h1>`;
  }
  
  let tableRows = [];
  
  const flushTable = () => {
    if (tableRows.length === 0) return;
    body += `<table border="1" cellspacing="0" cellpadding="6" style="border-collapse:collapse;border:1pt solid #064e3b;width:100%;margin:10pt 0;font-family:Calibri,sans-serif;font-size:10pt;">`;
    tableRows.forEach((row, idx) => {
      body += '<tr>';
      row.forEach(cell => {
        if (idx === 0) {
          body += `<td style="background-color:#064e3b;color:#ffffff;border:1pt solid #064e3b;padding:6pt 8pt;vertical-align:top;text-align:left;"><b>${escapeHTML(cell)}</b></td>`;
        } else {
          const bg = idx % 2 === 1 ? '#fefce8' : '#ffffff';
          body += `<td style="background-color:${bg};border:1pt solid #064e3b;padding:6pt 8pt;vertical-align:top;text-align:left;">${escapeHTML(cell)}</td>`;
        }
      });
      body += '</tr>';
    });
    body += '</table>';
    tableRows = [];
  };
  
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();
    
    if (trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.length > 2) {
      const cells = trimmed.slice(1, -1).split('|').map(c => c.trim());
      if (cells.every(c => /^[-:\s]+$/.test(c))) continue; // separator row
      tableRows.push(cells);
    } else {
      if (tableRows.length > 0) flushTable();
      
      if (trimmed === '') {
        body += `<p style="margin:0;font-family:Calibri,sans-serif;font-size:11pt;line-height:1;">&nbsp;</p>`;
      } else if (/^\d+[.)]\s/.test(trimmed)) {
        body += `<p style="font-family:Calibri,sans-serif;font-size:11pt;margin:4pt 0 4pt 18pt;text-align:justify;line-height:1.4;">${escapeHTML(trimmed)}</p>`;
      } else if (/^[a-z][.)]\s/i.test(trimmed)) {
        body += `<p style="font-family:Calibri,sans-serif;font-size:11pt;margin:4pt 0 4pt 28pt;text-align:justify;line-height:1.4;">${escapeHTML(trimmed)}</p>`;
      } else if (trimmed.startsWith('-')) {
        body += `<p style="font-family:Calibri,sans-serif;font-size:11pt;margin:4pt 0 4pt 24pt;text-align:justify;line-height:1.4;">&bull;&nbsp;&nbsp;${escapeHTML(trimmed.slice(1).trim())}</p>`;
      } else if (trimmed === trimmed.toUpperCase() && trimmed.length > 2 && trimmed.length < 80 && /[A-Z]/.test(trimmed) && !/^\d/.test(trimmed)) {
        body += `<h2 style="font-family:Calibri,sans-serif;color:#047857;font-size:14pt;margin:14pt 0 6pt 0;font-weight:bold;">${escapeHTML(trimmed)}</h2>`;
      } else {
        body += `<p style="font-family:Calibri,sans-serif;font-size:11pt;margin:6pt 0;text-align:justify;line-height:1.4;">${escapeHTML(trimmed)}</p>`;
      }
    }
  }
  if (tableRows.length > 0) flushTable();
  return body;
};

// Wrap body HTML with full Word-compatible document headers (for download)
const buildFullWordDocument = (text, title = '') => {
  const body = buildWordBodyHTML(text, title);
  return `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<meta name="ProgId" content="Word.Document">
<meta name="Generator" content="Microsoft Word 15">
<meta name="Originator" content="Microsoft Word 15">
<title>${escapeHTML(title || 'Dokumen RPS')}</title>
<!--[if gte mso 9]>
<xml>
<w:WordDocument>
<w:View>Print</w:View>
<w:Zoom>100</w:Zoom>
<w:DoNotOptimizeForBrowser/>
</w:WordDocument>
</xml>
<![endif]-->
<style>
@page WordSection1 { size: 21cm 29.7cm; margin: 2.54cm 2.54cm 2.54cm 2.54cm; }
div.WordSection1 { page: WordSection1; }
body { font-family: Calibri, sans-serif; font-size: 11pt; line-height: 1.4; color: #000; }
table { border-collapse: collapse; }
td, th { border: 1pt solid #064e3b; padding: 6pt 8pt; vertical-align: top; }
</style>
</head>
<body>
<div class="WordSection1">${body}</div>
</body>
</html>`;
};

// Try multiple methods to copy rich HTML+plain text to clipboard.
// Returns { success: bool, method: 'modern'|'execCommand'|'plain'|null }
const copyToClipboardRich = async (text, title = '') => {
  const html = buildWordBodyHTML(text, title);
  
  // Method 1: Modern Clipboard API (works on HTTPS with user activation)
  try {
    if (navigator.clipboard && typeof window.ClipboardItem === 'function') {
      const item = new window.ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([text], { type: 'text/plain' })
      });
      await navigator.clipboard.write([item]);
      return { success: true, method: 'modern' };
    }
  } catch (err) {
    console.warn('Modern Clipboard API failed:', err && err.message);
  }
  
  // Method 2: execCommand with selection trick. This works in iframes and
  // sandboxed contexts where the modern API is blocked. Word receives the
  // formatted HTML correctly through this path.
  try {
    const container = document.createElement('div');
    container.contentEditable = 'true';
    container.setAttribute('contenteditable', 'true');
    container.innerHTML = html;
    container.style.position = 'fixed';
    container.style.left = '-99999px';
    container.style.top = '0';
    container.style.opacity = '0';
    container.style.pointerEvents = 'none';
    container.style.userSelect = 'text';
    document.body.appendChild(container);
    
    const range = document.createRange();
    range.selectNodeContents(container);
    
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    
    sel.removeAllRanges();
    document.body.removeChild(container);
    
    if (ok) return { success: true, method: 'execCommand' };
  } catch (err) {
    console.warn('execCommand copy failed:', err && err.message);
  }
  
  // Method 3: Plain text only (last resort)
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return { success: true, method: 'plain' };
    }
    // Even older fallback: textarea + execCommand
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-99999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    if (ok) return { success: true, method: 'plain' };
  } catch (err) {
    console.error('All clipboard methods failed:', err);
  }
  
  return { success: false, method: null };
};

// Generate a real .docx file via the server, then trigger browser download.
// Returns a Promise so callers can await + show toast.
const downloadAsWordDoc = async (text, title = '', filename = 'dokumen') => {
  const response = await fetch('/api/export-docx', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text, title })
  });
  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    throw new Error(`Export gagal (${response.status}): ${errBody.slice(0, 200)}`);
  }
  const blob = await response.blob();
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  const safeName = (filename || 'dokumen').replace(/[^a-zA-Z0-9 _.-]/g, '_').slice(0, 100);
  link.download = safeName.endsWith('.docx') ? safeName : safeName + '.docx';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
};

const getKKNILevel = (jenjang) => {
  const map = { 'D3': 5, 'D4': 6, 'S1': 6, 'S2': 8, 'S3': 9 };
  return map[jenjang] || 6;
};

const getKKODescription = (jenjang) => {
  const lvl = getKKNILevel(jenjang);
  if (lvl <= 5) return 'level 5 KKNI (mampu menyelesaikan pekerjaan dengan menggunakan alat & metode tertentu, KKO ranah kognitif C2-C4 seperti menjelaskan, menerapkan, menganalisis)';
  if (lvl === 6) return 'level 6 KKNI (mampu mengaplikasikan, mengkaji, dan memanfaatkan IPTEK, KKO ranah kognitif C3-C5 seperti menerapkan, menganalisis, mengevaluasi)';
  if (lvl === 8) return 'level 8 KKNI (mampu mengembangkan IPTEK melalui riset, KKO ranah kognitif C5-C6 seperti mengevaluasi, mencipta, mengembangkan)';
  return 'level 9 KKNI (mampu mengembangkan teori baru, KKO ranah kognitif C6 seperti mencipta, merumuskan, mengkonstruksi)';
};

// ============================================================================
// SHARED UI COMPONENTS
// ============================================================================

const Btn = ({ onClick, children, variant = 'primary', size = 'md', disabled, className = '', icon: Icon, type = 'button' }) => {
  const sizes = { sm: 'px-3 py-1.5 text-xs', md: 'px-4 py-2.5 text-sm', lg: 'px-6 py-3 text-base' };
  const variants = {
    primary: 'bg-emerald-800 hover:bg-emerald-900 text-amber-50 shadow-md hover:shadow-lg',
    gold: 'bg-amber-500 hover:bg-amber-600 text-emerald-900 shadow-md hover:shadow-lg font-semibold',
    danger: 'bg-red-700 hover:bg-red-800 text-amber-50 shadow-md',
    ghost: 'bg-transparent hover:bg-emerald-50 text-emerald-800 border border-emerald-700',
    soft: 'bg-emerald-100 hover:bg-emerald-200 text-emerald-900 border border-emerald-300',
    ai: 'bg-gradient-to-r from-amber-500 via-amber-400 to-yellow-500 hover:from-amber-600 hover:to-yellow-600 text-emerald-950 shadow-md font-semibold border border-amber-600',
    outline: 'bg-white hover:bg-amber-50 text-emerald-800 border-2 border-emerald-800'
  };
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={`${sizes[size]} ${variants[variant]} rounded-lg font-medium tracking-wide transition-all duration-200 inline-flex items-center justify-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed ${className}`}
    >
      {Icon && <Icon size={size === 'sm' ? 14 : size === 'lg' ? 18 : 16} />}
      {children}
    </button>
  );
};

const Field = ({ label, children, required, hint }) => (
  <div className="mb-4">
    <label className="block text-sm font-semibold text-emerald-900 mb-1.5 tracking-wide">
      {label} {required && <span className="text-red-600">*</span>}
    </label>
    {hint && <p className="text-xs text-stone-600 mb-1.5 italic">{hint}</p>}
    {children}
  </div>
);

const Input = ({ value, onChange, placeholder, type = 'text', className = '' }) => (
  <input
    type={type}
    value={value}
    onChange={(e) => onChange(type === 'number' ? Number(e.target.value) : e.target.value)}
    placeholder={placeholder}
    className={`w-full px-3.5 py-2.5 text-sm border-2 border-emerald-200 rounded-lg focus:border-emerald-700 focus:ring-2 focus:ring-amber-300 focus:outline-none bg-white transition-all ${className}`}
  />
);

const Textarea = ({ value, onChange, placeholder, rows = 3, className = '' }) => (
  <textarea
    value={value}
    onChange={(e) => onChange(e.target.value)}
    placeholder={placeholder}
    rows={rows}
    className={`w-full px-3.5 py-2.5 text-sm border-2 border-emerald-200 rounded-lg focus:border-emerald-700 focus:ring-2 focus:ring-amber-300 focus:outline-none bg-white transition-all resize-y ${className}`}
  />
);

const Select = ({ value, onChange, options, className = '' }) => (
  <select
    value={value}
    onChange={(e) => onChange(e.target.value)}
    className={`w-full px-3.5 py-2.5 text-sm border-2 border-emerald-200 rounded-lg focus:border-emerald-700 focus:ring-2 focus:ring-amber-300 focus:outline-none bg-white transition-all ${className}`}
  >
    {options.map(opt => (
      <option key={typeof opt === 'string' ? opt : opt.value} value={typeof opt === 'string' ? opt : opt.value}>
        {typeof opt === 'string' ? opt : opt.label}
      </option>
    ))}
  </select>
);

const Checkbox = ({ checked, onChange, label }) => (
  <label className="flex items-start gap-2.5 cursor-pointer p-2.5 rounded-lg hover:bg-amber-50 transition-colors border border-transparent hover:border-amber-200">
    <input
      type="checkbox"
      checked={checked}
      onChange={(e) => onChange(e.target.checked)}
      className="mt-0.5 w-4 h-4 accent-emerald-700"
    />
    <span className="text-sm text-stone-800 leading-snug">{label}</span>
  </label>
);

const Card = ({ children, className = '', accent = 'emerald' }) => {
  const accents = {
    emerald: 'border-emerald-700',
    amber: 'border-amber-500',
    red: 'border-red-600'
  };
  return (
    <div className={`bg-white rounded-2xl shadow-lg border-t-4 ${accents[accent]} p-5 md:p-7 ${className}`}>
      {children}
    </div>
  );
};

const SectionTitle = ({ children, icon: Icon, accent = 'emerald' }) => {
  const accentColors = {
    emerald: 'text-emerald-800 border-emerald-700',
    amber: 'text-amber-700 border-amber-500',
    red: 'text-red-700 border-red-600'
  };
  return (
    <div className={`flex items-center gap-3 mb-5 pb-3 border-b-2 ${accentColors[accent]}`}>
      {Icon && <Icon size={26} />}
      <h2 className="text-xl md:text-2xl font-display font-bold tracking-wide">{children}</h2>
    </div>
  );
};

const Tag = ({ children, color = 'emerald', onRemove }) => {
  const colors = {
    emerald: 'bg-emerald-100 text-emerald-900 border-emerald-300',
    amber: 'bg-amber-100 text-amber-900 border-amber-400',
    red: 'bg-red-100 text-red-900 border-red-300'
  };
  return (
    <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${colors[color]}`}>
      {children}
      {onRemove && (
        <button onClick={onRemove} className="hover:bg-white/40 rounded-full p-0.5">
          <X size={12} />
        </button>
      )}
    </span>
  );
};

const Toast = ({ message, type, onClose }) => {
  useEffect(() => {
    const t = setTimeout(onClose, 3500);
    return () => clearTimeout(t);
  }, [onClose]);
  
  const styles = {
    success: 'bg-emerald-700 text-amber-50',
    error: 'bg-red-700 text-amber-50',
    info: 'bg-amber-500 text-emerald-950'
  };
  const Icon = type === 'success' ? CheckCircle2 : type === 'error' ? AlertCircle : Sparkles;
  
  return (
    <div className={`fixed top-6 right-6 z-50 ${styles[type]} px-5 py-3 rounded-xl shadow-2xl flex items-center gap-3 font-semibold animate-[slideIn_0.3s_ease-out]`}>
      <Icon size={20} />
      <span className="text-sm">{message}</span>
    </div>
  );
};

const LoadingOverlay = ({ message }) => (
  <div className="fixed inset-0 bg-emerald-950/70 backdrop-blur-sm z-50 flex items-center justify-center">
    <div className="bg-white rounded-2xl p-8 shadow-2xl flex flex-col items-center gap-4 max-w-sm mx-4 border-t-4 border-amber-500">
      <div className="relative">
        <div className="w-16 h-16 border-4 border-emerald-200 rounded-full"></div>
        <div className="w-16 h-16 border-4 border-emerald-700 border-t-transparent rounded-full animate-spin absolute inset-0"></div>
        <Sparkles size={20} className="absolute inset-0 m-auto text-amber-500" />
      </div>
      <p className="text-emerald-900 font-semibold text-center">{message || 'AI sedang bekerja...'}</p>
      <p className="text-xs text-stone-500 text-center">Mohon tunggu sebentar, kualitas yang baik membutuhkan waktu</p>
    </div>
  </div>
);

// Render AI text content with proper formatting (handles tables)
const RenderAIContent = ({ text }) => {
  if (!text) return null;
  const lines = text.split('\n');
  const blocks = [];
  let tableBuf = [];
  
  const flushTable = () => {
    if (tableBuf.length === 0) return;
    const rows = tableBuf
      .map(l => l.trim().slice(1, -1).split('|').map(c => c.trim()))
      .filter(r => !r.every(c => /^[-:\s]+$/.test(c)));
    blocks.push({ type: 'table', rows });
    tableBuf = [];
  };
  
  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith('|') && t.endsWith('|')) {
      tableBuf.push(line);
    } else {
      flushTable();
      blocks.push({ type: 'line', text: line });
    }
  }
  flushTable();
  
  return (
    <div className="space-y-1 text-sm leading-relaxed text-stone-800">
      {blocks.map((b, i) => {
        if (b.type === 'table') {
          return (
            <div key={i} className="my-4 overflow-x-auto rounded-lg border-2 border-emerald-700">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-emerald-800 text-amber-50">
                    {b.rows[0]?.map((c, j) => (
                      <th key={j} className="px-3 py-2.5 text-left font-semibold border border-emerald-900">{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {b.rows.slice(1).map((row, ri) => (
                    <tr key={ri} className={ri % 2 === 0 ? 'bg-amber-50/40' : 'bg-white'}>
                      {row.map((c, ci) => (
                        <td key={ci} className="px-3 py-2 border border-emerald-300 align-top">{c}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        const txt = b.text;
        if (txt.trim() === '') return <div key={i} className="h-2"></div>;
        if (txt.trim() === txt.trim().toUpperCase() && txt.trim().length > 2 && txt.trim().length < 80 && /[A-Z]/.test(txt)) {
          return <h4 key={i} className="font-bold text-emerald-800 mt-3 mb-1 tracking-wide">{txt}</h4>;
        }
        return <p key={i} className="whitespace-pre-wrap">{txt}</p>;
      })}
    </div>
  );
};

// ============================================================================
// MAIN APP
// ============================================================================

const STEPS = [
  { id: 1, title: 'Identitas', subtitle: 'Dosen & Mata Kuliah', icon: User },
  { id: 2, title: 'CPMK & Sub-CPMK', subtitle: 'Capaian Pembelajaran', icon: Target },
  { id: 3, title: 'Rencana Kegiatan', subtitle: '16 Pertemuan', icon: Calendar },
  { id: 4, title: 'Tabel RPS', subtitle: 'Rencana Pembelajaran Semester', icon: ScrollText },
  { id: 5, title: 'Komponen Penilaian', subtitle: 'Asesmen & Rubrik', icon: BarChart3 }
];

const METODE_OPTIONS = [
  'Project Based Learning',
  'Problem Based Learning',
  'Inquiry Based Learning',
  'Case Based Method'
];

const KOMPONEN_PENILAIAN_OPTIONS = [
  'Aktivitas Partisipatif (Individu)',
  'Aktivitas Partisipatif (Kelompok)',
  'Hasil PJBL/PBL/IBL/CBL (Individu)',
  'Hasil PJBL/PBL/IBL/CBL (Kelompok)',
  'Tugas',
  'Kuis',
  'UTS',
  'UAS'
];

const KEWIRAUSAHAAN_KEBANGSAAN_OPTIONS = [
  'Kewirausahaan',
  'Wawasan Kebangsaan'
];

const LOGO_SILIWANGI = 'data:image/webp;base64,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';

export default function GeneratorRPS() {
  const [step, setStep] = useState(1);
  const [toast, setToast] = useState(null);
  const [loading, setLoading] = useState(null);

  // STEP 1: IDENTITAS
  const [identitas, setIdentitas] = useState({
    namaDosen: '',
    namaMatkul: '',
    sksTeori: 2,
    sksPraktikum: 0,
    semester: '1',
    jenjang: 'S1',
    metodePembelajaran: [],
    metodeLainnya: '',
    cplList: [{ kode: '', bunyi: '' }],
    kewirausahaanKebangsaan: [],
    bahanKajian: '',
    deskripsiMatkul: '',
    komponenPenilaian: []
  });

  // STEP 2: CPMK & Sub-CPMK
  const [cpmkList, setCpmkList] = useState([]);
  const [subCpmkList, setSubCpmkList] = useState([]);

  // STEP 3: RENCANA KEGIATAN
  const [rencanaKegiatan, setRencanaKegiatan] = useState(
    Array.from({ length: 16 }, (_, i) => ({
      minggu: i + 1,
      kegiatan: '',
      komponen: '',
      indikator: ''
    }))
  );

  // STEP 4: TABEL RPS
  const [rpsTable, setRpsTable] = useState([]);
  const [modulAjar, setModulAjar] = useState({}); // key: minggu, value: text

  // STEP 5: KOMPONEN PENILAIAN
  const [komponenTable, setKomponenTable] = useState([]);
  const [instrumenRubrik, setInstrumenRubrik] = useState({}); // key: index, value: text

  // Modal state
  const [modal, setModal] = useState(null); // { type: 'modul'|'instrumen', index, content }

  // API key state (bring-your-own-key)
  const [apiKeyOpen, setApiKeyOpen] = useState(false);
  const [hasApiKey, setHasApiKey] = useState(() => Boolean(getStoredApiKey()));

  const showToast = (message, type = 'success') => setToast({ message, type });

  // On first load, if no API key is configured, prompt the user to enter one
  useEffect(() => {
    if (!getStoredApiKey()) {
      setApiKeyOpen(true);
    }
  }, []);

  // Inject Google Fonts
  useEffect(() => {
    const link = document.createElement('link');
    link.href = 'https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@500;600;700&family=Plus+Jakarta+Sans:wght@300;400;500;600;700;800&display=swap';
    link.rel = 'stylesheet';
    document.head.appendChild(link);
    
    const styleEl = document.createElement('style');
    styleEl.textContent = `
      .font-display { font-family: 'Cormorant Garamond', serif; }
      .font-body { font-family: 'Plus Jakarta Sans', system-ui, sans-serif; }
      body { font-family: 'Plus Jakarta Sans', system-ui, sans-serif; }
      @keyframes slideIn { from { transform: translateX(100%); opacity: 0; } to { transform: translateX(0); opacity: 1; } }
      @keyframes fadeUp { from { opacity: 0; transform: translateY(8px); } to { opacity: 1; transform: translateY(0); } }
      .animate-fadeUp { animation: fadeUp 0.4s ease-out; }
      .batik-bg {
        background-image: 
          radial-gradient(circle at 20% 30%, rgba(251, 191, 36, 0.08) 0%, transparent 25%),
          radial-gradient(circle at 80% 70%, rgba(220, 38, 38, 0.06) 0%, transparent 30%),
          radial-gradient(circle at 50% 50%, rgba(6, 78, 59, 0.04) 0%, transparent 50%);
      }
    `;
    document.head.appendChild(styleEl);
    return () => {
      document.head.removeChild(link);
      document.head.removeChild(styleEl);
    };
  }, []);

  // ============================================================================
  // STEP 1 HANDLERS
  // ============================================================================
  const updateIdentitas = (field, value) => setIdentitas(p => ({ ...p, [field]: value }));

  const toggleArrayItem = (field, item) => {
    setIdentitas(p => ({
      ...p,
      [field]: p[field].includes(item) ? p[field].filter(x => x !== item) : [...p[field], item]
    }));
  };

  const addCPL = () => updateIdentitas('cplList', [...identitas.cplList, { kode: '', bunyi: '' }]);
  const removeCPL = (i) => updateIdentitas('cplList', identitas.cplList.filter((_, idx) => idx !== i));
  const updateCPL = (i, field, value) => {
    const list = [...identitas.cplList];
    list[i][field] = value;
    updateIdentitas('cplList', list);
  };

  const generateBahanKajian = async () => {
    if (!identitas.namaMatkul) { showToast('Isi nama mata kuliah dulu', 'error'); return; }
    setLoading('Menyusun bahan kajian...');
    try {
      const result = await callAI(`Buatkan bahan kajian/materi pembelajaran lengkap untuk mata kuliah "${identitas.namaMatkul}" semester ${identitas.semester} jenjang ${identitas.jenjang}. Susun dalam bentuk daftar topik utama yang sistematis (sekitar 12-14 topik utama untuk 16 pertemuan termasuk UTS dan UAS). Setiap topik tulis dalam satu baris dengan nomor. Contoh format: 1. Pengantar dan kontrak kuliah\n2. Konsep dasar...\nGunakan bahasa akademik formal Indonesia.`);
      updateIdentitas('bahanKajian', result);
      showToast('Bahan kajian berhasil dibuat AI');
    } catch (e) {
      showToast(e.message || 'Gagal membuat bahan kajian', 'error');
    } finally { setLoading(null); }
  };

  const generateDeskripsi = async () => {
    if (!identitas.namaMatkul) { showToast('Isi nama mata kuliah dulu', 'error'); return; }
    setLoading('Menyusun deskripsi mata kuliah...');
    try {
      const metodeText = [...identitas.metodePembelajaran, identitas.metodeLainnya].filter(Boolean).join(', ') || 'metode pembelajaran aktif';
      const kkText = identitas.kewirausahaanKebangsaan.length > 0 
        ? `Mata kuliah ini juga terkait dengan ${identitas.kewirausahaanKebangsaan.join(' dan ')}.`
        : '';
      const result = await callAI(`Buatkan deskripsi mata kuliah "${identitas.namaMatkul}" jenjang ${identitas.jenjang} semester ${identitas.semester}. Deskripsi WAJIB memuat secara naratif dalam paragraf yang mengalir: 1) bahasa pengantar yang digunakan dalam perkuliahan; 2) metode pembelajaran yang digunakan yaitu ${metodeText}; 3) media teknologi pembelajaran yang digunakan (misal LMS, platform digital, perangkat lunak spesifik); 4) moda pembelajaran (luring, daring, atau bauran/blended); 5) bagaimana mata kuliah ini melatih keterampilan abad 21 (4C: critical thinking, creativity, collaboration, communication); 6) integrasi minimal salah satu dari literasi data, literasi teknologi, atau literasi manusia; 7) ${kkText} jelaskan kaitannya secara konkret. Tulis dalam 2-3 paragraf akademik yang padat dan koheren. Gunakan bahasa Indonesia formal.`);
      updateIdentitas('deskripsiMatkul', result);
      showToast('Deskripsi mata kuliah berhasil dibuat AI');
    } catch (e) {
      showToast(e.message || 'Gagal membuat deskripsi', 'error');
    } finally { setLoading(null); }
  };

  const validateStep1 = () => {
    const i = identitas;
    if (!i.namaDosen.trim()) return 'Nama dosen pengampu wajib diisi';
    if (!i.namaMatkul.trim()) return 'Nama mata kuliah wajib diisi';
    if (i.sksTeori + i.sksPraktikum < 1) return 'Total SKS minimal 1';
    if (i.metodePembelajaran.length === 0 && !i.metodeLainnya.trim()) return 'Pilih minimal 1 metode pembelajaran';
    if (i.cplList.length === 0 || !i.cplList[0].kode.trim()) return 'Tambahkan minimal 1 CPL';
    if (!i.bahanKajian.trim()) return 'Bahan kajian wajib diisi';
    if (!i.deskripsiMatkul.trim()) return 'Deskripsi mata kuliah wajib diisi';
    if (i.komponenPenilaian.length === 0) return 'Pilih minimal 1 komponen penilaian';
    return null;
  };

  // ============================================================================
  // STEP 2 HANDLERS
  // ============================================================================
  
  const generateCPMK = async () => {
    if (!identitas.cplList[0]?.kode) { showToast('CPL belum diisi', 'error'); return; }
    setLoading('AI sedang menyusun CPMK...');
    try {
      const cplStr = identitas.cplList.map(c => `${c.kode}: ${c.bunyi}`).join('\n');
      const prompt = `Buat 4-6 CPMK (Capaian Pembelajaran Mata Kuliah) untuk mata kuliah "${identitas.namaMatkul}" jenjang ${identitas.jenjang} berdasarkan CPL berikut:
${cplStr}

Setiap CPMK WAJIB memenuhi:
1. Constructive alignment dengan induk CPL nya (cantumkan kode CPL induk pada field indukCPL)
2. Mengandung tiga komponen: behavior (perilaku/KKO), subject matter (substansi materi), context (konteks penerapan)
3. Kata Kerja Operasional sesuai ${getKKODescription(identitas.jenjang)}
4. Berikan label level taksonomi: kognitif (C1-C6), afektif (A1-A5), psikomotor (P1-P5). Gunakan string kosong "" jika tidak ada di ranah tertentu.

Bahan kajian referensi:
${identitas.bahanKajian.slice(0, 1500)}

Kembalikan HANYA JSON ARRAY. Mulai langsung dengan [.
Struktur tiap elemen:
{"kode":"CPMK1","deskripsi":"kalimat lengkap CPMK","indukCPL":"CPL-S1, CPL-KU2","behavior":"menganalisis","subject":"prinsip X","context":"dalam kasus Y","kognitif":"C4","afektif":"A3","psikomotor":""}`;
      
      const result = await callAI(prompt, true, 5000);
      const arr = ensureArray(result);
      
      if (arr.length === 0) {
        throw new Error('AI tidak mengembalikan data CPMK. Silakan coba lagi.');
      }
      
      const parsed = arr.map((c, i) => ({
        id: `cpmk-${Date.now()}-${i}`,
        kode: c.kode || c.code || `CPMK${i+1}`,
        deskripsi: sanitizeAIOutput(c.deskripsi || c.description || ''),
        indukCPL: c.indukCPL || c.induk_cpl || c.parentCPL || '',
        behavior: c.behavior || '',
        subject: c.subject || c.subjectMatter || '',
        context: c.context || '',
        kognitif: c.kognitif || c.cognitive || '',
        afektif: c.afektif || c.affective || '',
        psikomotor: c.psikomotor || c.psychomotor || ''
      }));
      setCpmkList(parsed);
      showToast(`${parsed.length} CPMK berhasil dibuat AI`);
    } catch (e) {
      console.error('generateCPMK error:', e);
      showToast(e.message || 'Gagal membuat CPMK', 'error');
    } finally { setLoading(null); }
  };

  const generateSubCPMK = async () => {
    if (cpmkList.length === 0) { showToast('Buat CPMK dulu', 'error'); return; }
    setLoading('AI sedang menyusun Sub-CPMK...');
    try {
      const cpmkStr = cpmkList.map(c => `${c.kode}: ${c.deskripsi} (induk CPL: ${c.indukCPL || '-'})`).join('\n');
      const prompt = `Buat Sub-CPMK untuk masing-masing CPMK berikut. Setiap CPMK memiliki 2-3 Sub-CPMK. Total Sub-CPMK ideal 12-16 untuk dipetakan ke 14 pertemuan reguler (UTS dan UAS tidak dihitung).

Daftar CPMK:
${cpmkStr}

Mata kuliah: ${identitas.namaMatkul}
Jenjang: ${identitas.jenjang}

Setiap Sub-CPMK WAJIB memenuhi:
1. Constructive alignment dengan induk CPMK (cantumkan kode CPMK induk pada field indukCPMK)
2. Kalimat deskripsi mengandung tiga unsur: behavior (KKO), subject matter (substansi materi), context (konteks)
3. KKO sesuai ${getKKODescription(identitas.jenjang)}, setingkat lebih spesifik dari induk CPMK
4. Diberi label level taksonomi: kognitif (C1-C6), afektif (A1-A5), psikomotor (P1-P5). Gunakan string kosong "" jika ranah tersebut tidak ada.

Buat deskripsi yang ringkas namun bermakna (sekitar 15-25 kata per Sub-CPMK).

Format kode: gunakan "Sub-CPMK1.1", "Sub-CPMK1.2", "Sub-CPMK2.1" dst (angka pertama mengikuti CPMK induk, angka kedua urutan).

Kembalikan HANYA JSON ARRAY. Mulai langsung dengan karakter [.
Struktur tiap elemen:
{"kode":"Sub-CPMK1.1","deskripsi":"kalimat lengkap","indukCPMK":"CPMK1","behavior":"menjelaskan","subject":"konsep dasar X","context":"dalam konteks Y","kognitif":"C2","afektif":"","psikomotor":""}`;
      
      const result = await callAI(prompt, true, 8000);
      const arr = ensureArray(result);
      
      if (arr.length === 0) {
        throw new Error('AI tidak mengembalikan data Sub-CPMK. Silakan coba lagi.');
      }
      
      const parsed = arr.map((c, i) => ({
        id: `sub-${Date.now()}-${i}`,
        kode: c.kode || c.code || `Sub-CPMK${i+1}`,
        deskripsi: sanitizeAIOutput(c.deskripsi || c.description || ''),
        indukCPMK: c.indukCPMK || c.induk_cpmk || c.parentCPMK || c.parent || '',
        behavior: c.behavior || '',
        subject: c.subject || c.subjectMatter || c.subject_matter || '',
        context: c.context || '',
        kognitif: c.kognitif || c.cognitive || '',
        afektif: c.afektif || c.affective || '',
        psikomotor: c.psikomotor || c.psychomotor || ''
      }));
      setSubCpmkList(parsed);
      showToast(`${parsed.length} Sub-CPMK berhasil dibuat AI`);
    } catch (e) {
      console.error('generateSubCPMK error:', e);
      showToast(e.message || 'Gagal membuat Sub-CPMK', 'error');
    } finally { setLoading(null); }
  };

  const addCPMK = () => {
    const next = cpmkList.length + 1;
    setCpmkList([...cpmkList, {
      id: `cpmk-${Date.now()}`,
      kode: `CPMK${next}`, deskripsi: '', indukCPL: '', behavior: '', subject: '', context: '',
      kognitif: '', afektif: '', psikomotor: ''
    }]);
  };
  const updateCPMK = (id, field, value) => setCpmkList(cpmkList.map(c => c.id === id ? { ...c, [field]: value } : c));
  const removeCPMKItem = (id) => setCpmkList(cpmkList.filter(c => c.id !== id));

  const addSubCPMK = () => {
    const next = subCpmkList.length + 1;
    setSubCpmkList([...subCpmkList, {
      id: `sub-${Date.now()}`,
      kode: `Sub-CPMK${next}`, deskripsi: '', indukCPMK: '', behavior: '', subject: '', context: '',
      kognitif: '', afektif: '', psikomotor: ''
    }]);
  };
  const updateSubCPMK = (id, field, value) => setSubCpmkList(subCpmkList.map(c => c.id === id ? { ...c, [field]: value } : c));
  const removeSubCPMK = (id) => setSubCpmkList(subCpmkList.filter(c => c.id !== id));

  // ============================================================================
  // STEP 3 HANDLERS
  // ============================================================================
  
  const updateRencana = (idx, field, value) => {
    const list = [...rencanaKegiatan];
    list[idx] = { ...list[idx], [field]: value };
    // If user edits indikator and komponen is empty, infer komponen from text
    if (field === 'indikator' && !list[idx].komponen && value && value.trim().length > 5) {
      const inferred = matchKomponenFromText(value, identitas.komponenPenilaian);
      if (inferred) list[idx].komponen = inferred;
    }
    // If user edits kegiatan and komponen is empty, also try to infer
    if (field === 'kegiatan' && !list[idx].komponen && value) {
      const combined = `${value} ${list[idx].indikator || ''}`;
      const inferred = matchKomponenFromText(combined, identitas.komponenPenilaian);
      if (inferred) list[idx].komponen = inferred;
    }
    setRencanaKegiatan(list);
  };

  const generateAllRencana = async () => {
    if (subCpmkList.length === 0) { showToast('Buat Sub-CPMK dulu', 'error'); return; }
    setLoading('AI sedang menyusun rencana 16 pertemuan...');
    try {
      const subStr = subCpmkList.map(s => `${s.kode}: ${s.deskripsi}`).join('\n');
      const kpList = identitas.komponenPenilaian;
      const kpStr = kpList.map((k, i) => `${i+1}. ${k}`).join('\n');
      const prompt = `Buatkan rencana kegiatan pembelajaran untuk 16 pertemuan mata kuliah "${identitas.namaMatkul}". 
Pertemuan 8 = UTS, Pertemuan 16 = UAS. Pertemuan lainnya distribusikan Sub-CPMK secara proporsional.

Sub-CPMK tersedia:
${subStr}

Bahan kajian:
${identitas.bahanKajian.slice(0, 2000)}

Komponen penilaian yang DIPILIH dosen (wajib pilih SALAH SATU dari daftar ini saja, tulis PERSIS sama):
${kpStr}

Untuk setiap pertemuan tulis: 
1. kegiatan: kegiatan pembelajaran lengkap (topik, aktivitas mahasiswa, aktivitas dosen)
2. komponen: WAJIB salin tepat sama salah satu dari daftar di atas (mis. jika dipilih "Hasil PJBL/PBL/IBL/CBL (Individu)", tulis persis itu, jangan disingkat). Setiap pertemuan harus punya komponen, tidak boleh kosong. UTS minggu 8 wajib pakai "UTS", UAS minggu 16 wajib pakai "UAS".
3. indikator: indikator penilaian spesifik dan terukur untuk komponen tersebut.

Kembalikan JSON array tepat 16 elemen:
[{"minggu":1,"kegiatan":"deskripsi lengkap","komponen":"Kuis","indikator":"ketepatan menjawab kuis tentang ..."}]`;
      
      const result = await callAI(prompt, true, 6000);
      const arr = ensureArray(result);
      const newList = rencanaKegiatan.map((r, i) => {
        const found = arr.find(a => a.minggu === r.minggu) || arr[i];
        if (found) {
          // Normalize komponen to match dropdown options exactly
          let komponen = matchKomponenFromText(found.komponen || '', kpList);
          // If AI returned something that didn't match, try inferring from indikator + kegiatan
          if (!komponen) {
            const combined = `${found.indikator || ''} ${found.kegiatan || ''}`;
            komponen = matchKomponenFromText(combined, kpList);
          }
          return { 
            minggu: r.minggu, 
            kegiatan: sanitizeAIOutput(found.kegiatan || ''), 
            komponen,
            indikator: sanitizeAIOutput(found.indikator || '') 
          };
        }
        return r;
      });
      setRencanaKegiatan(newList);
      const filledCount = newList.filter(r => r.komponen).length;
      showToast(`Rencana 16 pertemuan berhasil dibuat (${filledCount} komponen terisi)`);
    } catch (e) {
      console.error('generateAllRencana error:', e);
      showToast(e.message || 'Gagal membuat rencana', 'error');
    } finally { setLoading(null); }
  };

  const generateOneRencana = async (idx) => {
    setLoading(`AI menyusun pertemuan ke-${idx+1}...`);
    try {
      const isUTS = idx === 7, isUAS = idx === 15;
      const subStr = subCpmkList.map(s => `${s.kode}: ${s.deskripsi}`).join('\n');
      const kpList = identitas.komponenPenilaian;
      const kpStr = kpList.map((k, i) => `${i+1}. ${k}`).join('\n');
      const prompt = `Buatkan kegiatan untuk pertemuan ke-${idx+1} mata kuliah "${identitas.namaMatkul}". ${isUTS ? 'Pertemuan ini adalah UTS, gunakan komponen "UTS".' : isUAS ? 'Pertemuan ini adalah UAS, gunakan komponen "UAS".' : ''}

Sub-CPMK tersedia: ${subStr}

Komponen penilaian yang DIPILIH dosen (WAJIB pilih SALAH SATU, tulis persis sama):
${kpStr}

Kembalikan JSON: {"kegiatan":"deskripsi lengkap","komponen":"salin tepat dari daftar di atas","indikator":"indikator penilaian spesifik"}`;
      const r = await callAI(prompt, true, 1500);
      const indikator = sanitizeAIOutput(r.indikator || '');
      const kegiatan = sanitizeAIOutput(r.kegiatan || '');
      let komponen = matchKomponenFromText(r.komponen || '', kpList);
      if (!komponen) {
        komponen = matchKomponenFromText(`${indikator} ${kegiatan}`, kpList);
      }
      // Apply all updates at once to avoid multiple state updates
      const list = [...rencanaKegiatan];
      list[idx] = { ...list[idx], kegiatan, komponen, indikator };
      setRencanaKegiatan(list);
      showToast(`Pertemuan ke-${idx+1} berhasil dibuat${komponen ? '' : ' (komponen perlu dipilih manual)'}`);
    } catch (e) {
      console.error('generateOneRencana error:', e);
      showToast(e.message || 'Gagal', 'error');
    } finally { setLoading(null); }
  };

  // ============================================================================
  // STEP 4 HANDLERS - GENERATE TABEL RPS
  // ============================================================================
  
  const totalSKS = identitas.sksTeori + identitas.sksPraktikum;
  const totalMenitSemester = totalSKS * 45 * 60; // 45 jam = 2700 menit per SKS
  const menitPerMinggu = Math.round(totalMenitSemester / 16);

  const generateRPSTable = async () => {
    if (rencanaKegiatan.some(r => !r.kegiatan)) {
      showToast('Lengkapi rencana kegiatan dulu', 'error'); return;
    }
    setLoading('AI menyusun Tabel RPS lengkap...');
    try {
      const subStr = subCpmkList.map(s => `${s.kode}: ${s.deskripsi}`).join('\n');
      const rencStr = rencanaKegiatan.map(r => `Minggu ${r.minggu}: ${r.kegiatan} | Komp: ${r.komponen} | Indikator: ${r.indikator}`).join('\n');
      const metodeStr = [...identitas.metodePembelajaran, identitas.metodeLainnya].filter(Boolean).join(', ');
      
      const prompt = `Buatkan isi Tabel RPS untuk 16 pertemuan mata kuliah "${identitas.namaMatkul}" (${totalSKS} SKS, ${identitas.sksTeori} teori + ${identitas.sksPraktikum} praktikum).

Sub-CPMK tersedia:
${subStr}

Rencana kegiatan per minggu:
${rencStr}

Metode pembelajaran terpilih: ${metodeStr}

Untuk setiap minggu, isi:
1. subCPMK: kode Sub-CPMK yang relevan saja, contoh "Sub-CPMK1, Sub-CPMK2". Untuk minggu UTS dan UAS bisa kosong atau gabungan.
2. materi: topik materi pembelajaran spesifik untuk minggu tersebut
3. luring: kegiatan tatap muka offline. WAJIB cantumkan dalam satu paragraf padat: bentuk pembelajaran (Blended Learning), modalitas (tatap muka kelas), metode pembelajaran spesifik, pengalaman belajar mahasiswa.
4. daring: kegiatan online. WAJIB cantumkan: bentuk pembelajaran (Blended Learning), modalitas (online sinkron/asinkron via LMS), metode pembelajaran, pengalaman belajar mahasiswa.
5. estimasiWaktu: total menit per minggu, sesuaikan agar total 16 minggu sekitar ${totalMenitSemester} menit (${totalSKS} SKS x 45 jam x 60 menit). Contoh "${menitPerMinggu} menit"
6. bobotPenilaian: persentase, contoh "5%" atau "10%". Total 16 minggu harus 100%. UTS biasanya 25-30%, UAS 30-40%, sisanya distribusikan.

Kembalikan JSON array 16 elemen:
[{"minggu":1,"subCPMK":"Sub-CPMK1","materi":"...","luring":"...","daring":"...","estimasiWaktu":"...","bobotPenilaian":"..."}]`;
      
      const result = await callAI(prompt, true, 8000);
      const arr = ensureArray(result);
      const table = Array.from({ length: 16 }, (_, i) => {
        const found = arr.find(a => a.minggu === i + 1) || arr[i] || {};
        return {
          minggu: i + 1,
          subCPMK: found.subCPMK || '',
          materi: sanitizeAIOutput(found.materi || ''),
          luring: sanitizeAIOutput(found.luring || ''),
          daring: sanitizeAIOutput(found.daring || ''),
          estimasiWaktu: found.estimasiWaktu || `${menitPerMinggu} menit`,
          sumberPembelajaran: '',
          bobotPenilaian: found.bobotPenilaian || ''
        };
      });
      setRpsTable(table);
      showToast('Tabel RPS berhasil disusun AI');
    } catch (e) {
      showToast(e.message || 'Gagal', 'error');
    } finally { setLoading(null); }
  };

  const updateRPS = (idx, field, value) => {
    const list = [...rpsTable];
    list[idx] = { ...list[idx], [field]: value };
    setRpsTable(list);
  };

  const generateModulAjar = async (idx) => {
    const row = rpsTable[idx];
    if (!row?.materi) { showToast('Materi belum diisi', 'error'); return; }
    setLoading(`Membuat modul ajar minggu ${row.minggu}...`);
    try {
      const subDescs = subCpmkList.filter(s => row.subCPMK.includes(s.kode)).map(s => `${s.kode}: ${s.deskripsi}`).join('\n');
      const prompt = `Buatkan MODUL AJAR lengkap untuk minggu ke-${row.minggu} mata kuliah "${identitas.namaMatkul}".

Sub-CPMK yang dibebankan:
${subDescs || row.subCPMK}

Materi pembelajaran: ${row.materi}

Modul ajar WAJIB memuat bagian-bagian berikut secara urut dan lengkap, gunakan judul kapital sebagai pemisah bagian:

PENDAHULUAN
- gambaran umum topik dan urgensinya
- relevansi dengan capaian pembelajaran
- prasyarat pengetahuan

TUJUAN PEMBELAJARAN
- tuliskan ulang Sub-CPMK yang dibebankan

URAIAN MATERI
- bahas topik secara mendalam dan sistematis
- berikan contoh konkret dan ilustrasi
- jelaskan konsep kunci
- sertakan analogi yang membantu pemahaman

CONTOH KASUS
- 2-3 contoh kasus aplikasi materi

LATIHAN MANDIRI
- 3-5 soal latihan dengan tingkat kesulitan beragam

RANGKUMAN
- poin-poin penting yang harus dipahami

DAFTAR PUSTAKA
- 3-5 referensi akademik yang relevan dengan format penulisan APA

Tulis modul ajar dengan bahasa akademik formal, padat dan komprehensif (sekitar 1500-2500 kata).`;
      
      const result = await callAI(prompt, false, 6000);
      setModulAjar({ ...modulAjar, [idx]: result });
      setModal({ type: 'modul', index: idx, content: result });
      showToast('Modul ajar berhasil dibuat');
    } catch (e) {
      showToast(e.message || 'Gagal', 'error');
    } finally { setLoading(null); }
  };

  // ============================================================================
  // STEP 5 HANDLERS - KOMPONEN PENILAIAN
  // ============================================================================
  
  const generateKomponenTable = async () => {
    if (rpsTable.length === 0) { showToast('Buat Tabel RPS dulu', 'error'); return; }
    
    // One row per week that has a komponen filled in. Do NOT merge weeks
    // even if they use the same component type.
    const weeklyAssessments = rencanaKegiatan
      .map((r, idx) => ({
        minggu: r.minggu,
        komponen: (r.komponen || '').trim(),
        indikator: (r.indikator || '').trim(),
        rpsRow: rpsTable[idx]
      }))
      .filter(w => w.komponen);
    
    if (weeklyAssessments.length === 0) {
      showToast('Belum ada komponen penilaian terisi di Langkah 3', 'error');
      return;
    }
    
    setLoading(`AI menyusun ${weeklyAssessments.length} baris komponen penilaian...`);
    try {
      const cplStr = identitas.cplList.map(c => `${c.kode}: ${c.bunyi}`).join('\n');
      const cpmkStr = cpmkList.map(c => `${c.kode}: ${c.deskripsi} (induk CPL: ${c.indukCPL || '-'})`).join('\n');
      const subStr = subCpmkList.map(s => `${s.kode}: ${s.deskripsi} (induk CPMK: ${s.indukCPMK || '-'})`).join('\n');
      
      const inputRows = weeklyAssessments.map((w, i) => 
        `${i + 1}. Minggu ${w.minggu} | komponen: "${w.komponen}" | indikator: "${w.indikator}" | subCPMK: "${w.rpsRow?.subCPMK || '-'}" | bobotRPS: "${w.rpsRow?.bobotPenilaian || '-'}"`
      ).join('\n');
      
      const prompt = `Buat tabel komponen penilaian dengan TEPAT ${weeklyAssessments.length} baris. ATURAN UTAMA: setiap entri penilaian per minggu = SATU BARIS terpisah. JANGAN gabungkan baris meskipun komponennya sama (contoh: jika "Tugas" muncul di Minggu 3, 5, dan 7, hasilnya WAJIB 3 baris terpisah, bukan 1 baris gabungan).

Daftar entri penilaian (urutan harus dipertahankan):
${inputRows}

Referensi CPL:
${cplStr}

Referensi CPMK:
${cpmkStr}

Referensi Sub-CPMK:
${subStr}

Untuk SETIAP entri di atas, buat satu baris dengan field:
1. minggu: nomor minggu sesuai input (angka)
2. komponen: nama komponen penilaian sesuai input
3. indikator: indikator penilaian, perbaiki/perjelas dari input agar spesifik dan terukur
4. kriteria: kriteria dan teknik penilaian (test/non-test, tertulis/lisan, kinerja, observasi, produk, portofolio, dll.) sesuai jenis komponennya
5. formatifSumatif: "Formatif" atau "Sumatif". UTS dan UAS = Sumatif. Tugas/proyek besar/hasil PJBL/PBL/IBL/CBL = Sumatif. Kuis ringan, aktivitas partisipatif = Formatif.
6. cpl_cpmk_subcpmk: kode CPL, CPMK, dan Sub-CPMK yang diukur. Telusuri dari subCPMK input ke induk CPMK nya, lalu ke induk CPL nya. Format contoh: "CPL-S1, CPMK1, Sub-CPMK1.2".
7. bobot: persentase. WAJIB: untuk baris FORMATIF kosongkan (string ""). Total bobot semua baris SUMATIF harus 100%. Distribusi: UTS 25-30%, UAS 30-40%, tugas/proyek besar 5-15% per item, sisanya tersebar.

Kembalikan HANYA JSON ARRAY dengan TEPAT ${weeklyAssessments.length} elemen, urutan sama dengan input. Mulai dengan [.

Format:
[{"minggu":1,"komponen":"...","indikator":"...","kriteria":"...","formatifSumatif":"Formatif","cpl_cpmk_subcpmk":"...","bobot":""}]`;
      
      const result = await callAI(prompt, true, 8000);
      const arr = ensureArray(result);
      
      if (arr.length === 0) {
        throw new Error('AI tidak mengembalikan data komponen penilaian');
      }
      
      // Map AI output to weekly assessments. If AI returned fewer rows than
      // expected, pad with input data. If more, truncate.
      const table = weeklyAssessments.map((w, i) => {
        const r = arr[i] || {};
        const fmt = r.formatifSumatif || 'Sumatif';
        return {
          id: `kp-${Date.now()}-${i}`,
          minggu: r.minggu || w.minggu,
          komponen: r.komponen || w.komponen,
          indikator: sanitizeAIOutput(r.indikator || w.indikator || ''),
          kriteria: sanitizeAIOutput(r.kriteria || ''),
          formatifSumatif: fmt,
          cpl_cpmk_subcpmk: r.cpl_cpmk_subcpmk || '',
          bobot: fmt === 'Formatif' ? '' : (r.bobot || ''),
          instrumen: ''
        };
      });
      setKomponenTable(table);
      showToast(`${table.length} baris komponen penilaian berhasil disusun`);
    } catch (e) {
      console.error('generateKomponenTable error:', e);
      showToast(e.message || 'Gagal', 'error');
    } finally { setLoading(null); }
  };

  const updateKomponen = (id, field, value) => {
    const list = komponenTable.map(k => {
      if (k.id !== id) return k;
      const updated = { ...k, [field]: value };
      if (field === 'formatifSumatif' && value === 'Formatif') updated.bobot = '';
      return updated;
    });
    setKomponenTable(list);
  };

  const removeKomponen = (id) => setKomponenTable(komponenTable.filter(k => k.id !== id));
  const addKomponen = () => setKomponenTable([...komponenTable, {
    id: `kp-${Date.now()}`,
    minggu: '', komponen: '', indikator: '', kriteria: '', formatifSumatif: 'Sumatif',
    cpl_cpmk_subcpmk: '', bobot: '', instrumen: ''
  }]);

  const generateInstrumen = async (id) => {
    const row = komponenTable.find(k => k.id === id);
    if (!row) return;
    if (!row.komponen || !row.indikator) { showToast('Lengkapi komponen dan indikator dulu', 'error'); return; }
    setLoading(`Membuat instrumen & rubrik untuk ${row.komponen}...`);
    try {
      const prompt = `Buatkan INSTRUMEN ASESMEN dan RUBRIK PENILAIAN lengkap untuk:

Komponen Penilaian: ${row.komponen}
Indikator Penilaian: ${row.indikator}
Kriteria dan Teknik Penilaian: ${row.kriteria}
Tipe: ${row.formatifSumatif}
CPL/CPMK/Sub-CPMK yang diukur: ${row.cpl_cpmk_subcpmk}
Mata Kuliah: ${identitas.namaMatkul} (jenjang ${identitas.jenjang})

Susun output dengan struktur berikut secara urut, gunakan judul kapital:

INSTRUMEN ASESMEN
Cantumkan instrumen LENGKAP yang siap digunakan. Sesuaikan bentuknya dengan kriteria/teknik penilaian:
- Jika test tertulis: berikan 5-10 soal lengkap dengan petunjuk pengerjaan
- Jika non-test (observasi/kinerja/produk): berikan lembar observasi atau panduan tugas lengkap
- Jika kuis: berikan soal-soal kuis lengkap
- Jika tugas/proyek: berikan rincian penugasan, ketentuan output, dan timeline
Sertakan petunjuk pengerjaan, alokasi waktu, dan ketentuan teknis.

RUBRIK PENILAIAN
Sajikan rubrik dalam bentuk TABEL dengan format pipe yang rapi. Wajib memiliki kolom:
| Aspek/Kriteria | Sangat Baik (85-100) | Baik (70-84) | Cukup (55-69) | Kurang (0-54) | Bobot |
Setiap aspek harus memiliki deskriptor yang jelas dan dapat diukur untuk setiap level. Buat 4-6 aspek penilaian yang spesifik untuk indikator yang diukur.

PETUNJUK PENGGUNAAN RUBRIK
Jelaskan bagaimana cara menghitung skor akhir dan interpretasinya.

Pastikan instrumen dan rubrik benar-benar selaras dengan indikator dan kriteria penilaian yang diberikan. Gunakan bahasa akademik Indonesia formal.`;
      
      const result = await callAI(prompt, false, 5000);
      const newTable = komponenTable.map(k => k.id === id ? { ...k, instrumen: result } : k);
      setKomponenTable(newTable);
      const idx = komponenTable.findIndex(k => k.id === id);
      setInstrumenRubrik({ ...instrumenRubrik, [id]: result });
      setModal({ type: 'instrumen', index: idx, content: result, id });
      showToast('Instrumen & rubrik berhasil dibuat');
    } catch (e) {
      showToast(e.message || 'Gagal', 'error');
    } finally { setLoading(null); }
  };

  const handleCopyToWord = async (text, title) => {
    const result = await copyToClipboardRich(text, title);
    if (!result.success) {
      showToast('Gagal menyalin. Coba tombol Unduh sebagai .doc.', 'error');
      return;
    }
    if (result.method === 'plain') {
      showToast('Tersalin sebagai teks polos. Untuk format penuh, gunakan tombol Unduh .doc', 'info');
    } else {
      showToast('Tersalin lengkap dengan format. Paste (Ctrl+V) di Word.', 'success');
    }
  };

  const handleDownloadAsDoc = async (text, title) => {
    try {
      const safeTitle = (title || 'dokumen').replace(/[^a-zA-Z0-9 _.-]/g, '_').slice(0, 80);
      setLoading('Menyusun file Word .docx...');
      await downloadAsWordDoc(text, title, safeTitle);
      showToast('File .docx berhasil diunduh. Buka dengan Microsoft Word.', 'success');
    } catch (e) {
      console.error('Download error:', e);
      showToast(e.message || 'Gagal mengunduh file', 'error');
    } finally {
      setLoading(null);
    }
  };

  // ============================================================================
  // RENDER STEPS
  // ============================================================================
  
  const renderStep1 = () => (
    <div className="space-y-6 animate-fadeUp">
      <Card accent="emerald">
        <SectionTitle icon={User} accent="emerald">Identitas Dosen & Mata Kuliah</SectionTitle>
        <div className="grid md:grid-cols-2 gap-x-6">
          <Field label="Nama Dosen Pengampu" required>
            <Input value={identitas.namaDosen} onChange={v => updateIdentitas('namaDosen', v)} placeholder="contoh: Dr. Hj. Siti Maryam, M.Pd." />
          </Field>
          <Field label="Nama Mata Kuliah" required>
            <Input value={identitas.namaMatkul} onChange={v => updateIdentitas('namaMatkul', v)} placeholder="contoh: Pengantar Pendidikan" />
          </Field>
          <Field label="Jumlah SKS Teori" required>
            <Input type="number" value={identitas.sksTeori} onChange={v => updateIdentitas('sksTeori', Math.max(0, v))} />
          </Field>
          <Field label="Jumlah SKS Praktikum" required>
            <Input type="number" value={identitas.sksPraktikum} onChange={v => updateIdentitas('sksPraktikum', Math.max(0, v))} />
          </Field>
          <Field label="Semester" required>
            <Select value={identitas.semester} onChange={v => updateIdentitas('semester', v)} options={['1','2','3','4','5','6','7','8']} />
          </Field>
          <Field label="Jenjang" required>
            <Select value={identitas.jenjang} onChange={v => updateIdentitas('jenjang', v)} options={['D3','D4','S1','S2','S3']} />
          </Field>
        </div>
        <div className="mt-2 px-4 py-2 bg-amber-50 border-l-4 border-amber-500 rounded text-xs text-emerald-900">
          <Sparkles size={12} className="inline mr-1" />
          Total SKS: <b>{totalSKS}</b> | Estimasi total waktu pembelajaran semester: <b>{totalMenitSemester.toLocaleString('id-ID')} menit</b> ({(totalSKS * 45)} jam)
        </div>
      </Card>

      <Card accent="amber">
        <SectionTitle icon={Layers} accent="amber">Metode Pembelajaran</SectionTitle>
        <p className="text-xs text-stone-600 mb-3 italic">Pilih satu atau lebih metode pembelajaran yang akan digunakan</p>
        <div className="grid md:grid-cols-2 gap-1 mb-4">
          {METODE_OPTIONS.map(m => (
            <Checkbox key={m} checked={identitas.metodePembelajaran.includes(m)} onChange={() => toggleArrayItem('metodePembelajaran', m)} label={m} />
          ))}
        </div>
        <Field label="Metode Lainnya (opsional)">
          <Input value={identitas.metodeLainnya} onChange={v => updateIdentitas('metodeLainnya', v)} placeholder="contoh: Discovery Learning, Cooperative Learning" />
        </Field>
      </Card>

      <Card accent="emerald">
        <SectionTitle icon={Award} accent="emerald">CPL yang Dibebankan pada Mata Kuliah</SectionTitle>
        <div className="space-y-3">
          {identitas.cplList.map((cpl, i) => (
            <div key={i} className="grid md:grid-cols-[1fr_3fr_auto] gap-3 items-start p-3 bg-emerald-50/50 rounded-lg border border-emerald-200">
              <Field label={`Kode CPL ${i+1}`}>
                <Input value={cpl.kode} onChange={v => updateCPL(i, 'kode', v)} placeholder="CPL-S1, CPL-KU2" />
              </Field>
              <Field label="Bunyi CPL">
                <Textarea rows={2} value={cpl.bunyi} onChange={v => updateCPL(i, 'bunyi', v)} placeholder="Mahasiswa mampu..." />
              </Field>
              <div className="md:pt-7">
                <Btn variant="danger" size="sm" icon={Trash2} onClick={() => removeCPL(i)} disabled={identitas.cplList.length <= 1}>Hapus</Btn>
              </div>
            </div>
          ))}
        </div>
        <Btn variant="ghost" size="sm" icon={Plus} onClick={addCPL} className="mt-3">Tambah CPL</Btn>
      </Card>

      <Card accent="red">
        <SectionTitle icon={Lightbulb} accent="red">Keterkaitan Tambahan</SectionTitle>
        <p className="text-xs text-stone-600 mb-2 italic">Apakah mata kuliah ini terkait dengan kewirausahaan atau wawasan kebangsaan?</p>
        <div className="grid md:grid-cols-2 gap-1">
          {KEWIRAUSAHAAN_KEBANGSAAN_OPTIONS.map(k => (
            <Checkbox key={k} checked={identitas.kewirausahaanKebangsaan.includes(k)} onChange={() => toggleArrayItem('kewirausahaanKebangsaan', k)} label={k} />
          ))}
        </div>
      </Card>

      <Card accent="amber">
        <SectionTitle icon={BookOpen} accent="amber">Bahan Kajian / Materi Pembelajaran</SectionTitle>
        <Field label="Daftar Bahan Kajian" hint="Tulis manual atau biarkan AI yang menyusunkan untuk Anda">
          <Textarea rows={8} value={identitas.bahanKajian} onChange={v => updateIdentitas('bahanKajian', v)} 
            placeholder="1. Topik pertama&#10;2. Topik kedua&#10;3. Topik ketiga&#10;..." />
        </Field>
        <Btn variant="ai" icon={Wand2} onClick={generateBahanKajian}>Dibuatkan oleh AI</Btn>
      </Card>

      <Card accent="emerald">
        <SectionTitle icon={FileText} accent="emerald">Deskripsi Mata Kuliah</SectionTitle>
        <Field label="Deskripsi" hint="Akan memuat: bahasa pengantar, metode, media teknologi, moda pembelajaran, keterampilan abad 21, integrasi literasi, kewirausahaan/kebangsaan">
          <Textarea rows={8} value={identitas.deskripsiMatkul} onChange={v => updateIdentitas('deskripsiMatkul', v)} 
            placeholder="Mata kuliah ini membahas..." />
        </Field>
        <Btn variant="ai" icon={Wand2} onClick={generateDeskripsi}>Dibuatkan oleh AI</Btn>
      </Card>

      <Card accent="red">
        <SectionTitle icon={ClipboardList} accent="red">Komponen Penilaian</SectionTitle>
        <p className="text-xs text-stone-600 mb-2 italic">Pilih komponen penilaian yang akan digunakan (boleh lebih dari satu)</p>
        <div className="grid md:grid-cols-2 gap-1">
          {KOMPONEN_PENILAIAN_OPTIONS.map(k => (
            <Checkbox key={k} checked={identitas.komponenPenilaian.includes(k)} onChange={() => toggleArrayItem('komponenPenilaian', k)} label={k} />
          ))}
        </div>
      </Card>
    </div>
  );

  const renderStep2 = () => (
    <div className="space-y-6 animate-fadeUp">
      <Card accent="emerald">
        <SectionTitle icon={Target} accent="emerald">CPMK (Capaian Pembelajaran Mata Kuliah)</SectionTitle>
        <div className="flex gap-2 flex-wrap mb-4">
          <Btn variant="ai" icon={Wand2} onClick={generateCPMK}>Buat CPMK dengan AI</Btn>
          <Btn variant="ghost" icon={Plus} onClick={addCPMK}>Tambah CPMK Manual</Btn>
        </div>
        {cpmkList.length === 0 ? (
          <div className="text-center py-12 bg-emerald-50/50 rounded-xl border-2 border-dashed border-emerald-300">
            <Target size={48} className="mx-auto text-emerald-300 mb-3" />
            <p className="text-stone-600 italic">Belum ada CPMK. Klik tombol AI atau tambah manual.</p>
          </div>
        ) : (
          <div className="space-y-4">
            {cpmkList.map((c, i) => <CPMKCard key={c.id} cpmk={c} index={i} onUpdate={(f,v) => updateCPMK(c.id, f, v)} onRemove={() => removeCPMKItem(c.id)} cplOptions={identitas.cplList} />)}
          </div>
        )}
      </Card>

      <Card accent="amber">
        <SectionTitle icon={Layers} accent="amber">Sub-CPMK</SectionTitle>
        <div className="flex gap-2 flex-wrap mb-4">
          <Btn variant="ai" icon={Wand2} onClick={generateSubCPMK} disabled={cpmkList.length === 0}>Buat Sub-CPMK dengan AI</Btn>
          <Btn variant="ghost" icon={Plus} onClick={addSubCPMK}>Tambah Sub-CPMK Manual</Btn>
        </div>
        {subCpmkList.length === 0 ? (
          <div className="text-center py-12 bg-amber-50/50 rounded-xl border-2 border-dashed border-amber-300">
            <Layers size={48} className="mx-auto text-amber-300 mb-3" />
            <p className="text-stone-600 italic">Belum ada Sub-CPMK. Buat CPMK dulu, kemudian generate Sub-CPMK.</p>
          </div>
        ) : (
          <div className="space-y-4">
            {subCpmkList.map((s, i) => <SubCPMKCard key={s.id} sub={s} index={i} onUpdate={(f,v) => updateSubCPMK(s.id, f, v)} onRemove={() => removeSubCPMK(s.id)} cpmkOptions={cpmkList} />)}
          </div>
        )}
      </Card>
    </div>
  );

  const renderStep3 = () => (
    <div className="space-y-6 animate-fadeUp">
      <Card accent="emerald">
        <SectionTitle icon={Calendar} accent="emerald">Rencana Kegiatan per Pertemuan (16 Minggu)</SectionTitle>
        <p className="text-sm text-stone-700 mb-4 leading-relaxed">
          Pada langkah ini, Anda dapat mengisi rencana kegiatan tiap pertemuan beserta rencana penilaiannya. 
          Pertemuan ke-8 biasanya UTS dan ke-16 UAS. Gunakan tombol AI untuk pengisian otomatis.
        </p>
        <div className="flex gap-2 mb-5">
          <Btn variant="ai" icon={Wand2} onClick={generateAllRencana}>Buat Semua dengan AI</Btn>
        </div>
        
        <div className="space-y-3">
          {rencanaKegiatan.map((r, i) => (
            <div key={i} className="bg-gradient-to-br from-emerald-50/40 to-amber-50/30 rounded-xl border-2 border-emerald-200 p-4">
              <div className="flex items-center justify-between mb-3">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-full bg-emerald-800 text-amber-50 flex items-center justify-center font-bold text-sm">
                    {r.minggu}
                  </div>
                  <h4 className="font-display text-lg font-bold text-emerald-900">
                    Pertemuan ke-{r.minggu}
                    {r.minggu === 8 && <Tag color="red">UTS</Tag>}
                    {r.minggu === 16 && <Tag color="red">UAS</Tag>}
                  </h4>
                </div>
                <Btn variant="ai" size="sm" icon={Wand2} onClick={() => generateOneRencana(i)}>AI</Btn>
              </div>
              
              <div className="grid md:grid-cols-2 gap-4">
                <Field label="Rencana Kegiatan">
                  <Textarea rows={4} value={r.kegiatan} onChange={v => updateRencana(i, 'kegiatan', v)} 
                    placeholder="Deskripsikan kegiatan pembelajaran minggu ini..." />
                </Field>
                <div>
                  <Field label="Komponen Penilaian">
                    <Select 
                      value={r.komponen} 
                      onChange={v => updateRencana(i, 'komponen', v)} 
                      options={[{value:'',label:'-- Pilih komponen --'}, ...identitas.komponenPenilaian.map(k => ({value:k,label:k}))]} 
                    />
                  </Field>
                  <Field label="Indikator Penilaian">
                    <Textarea rows={2} value={r.indikator} onChange={v => updateRencana(i, 'indikator', v)} 
                      placeholder="contoh: ketepatan menjelaskan konsep X" />
                  </Field>
                </div>
              </div>
            </div>
          ))}
        </div>
      </Card>
    </div>
  );

  const renderStep4 = () => (
    <div className="space-y-6 animate-fadeUp">
      <Card accent="emerald">
        <SectionTitle icon={ScrollText} accent="emerald">Tabel Rencana Pembelajaran Semester</SectionTitle>
        <div className="flex gap-2 flex-wrap mb-4">
          <Btn variant="ai" icon={Wand2} onClick={generateRPSTable}>Generate Tabel RPS dengan AI</Btn>
        </div>
        
        {rpsTable.length === 0 ? (
          <div className="text-center py-16 bg-emerald-50/50 rounded-xl border-2 border-dashed border-emerald-300">
            <ScrollText size={56} className="mx-auto text-emerald-300 mb-3" />
            <p className="text-stone-600 italic">Klik tombol Generate untuk membuat Tabel RPS otomatis berdasarkan langkah sebelumnya</p>
          </div>
        ) : (
          <div className="space-y-1 overflow-x-auto rounded-xl border-2 border-emerald-700 shadow-md">
            <table className="w-full text-xs min-w-[1400px]">
              <thead className="bg-emerald-800 text-amber-50 sticky top-0">
                <tr>
                  <th className="px-2 py-3 border border-emerald-900 text-center w-14">Mgg</th>
                  <th className="px-2 py-3 border border-emerald-900 w-32">Sub-CPMK</th>
                  <th className="px-2 py-3 border border-emerald-900 w-48">Materi Pembelajaran</th>
                  <th className="px-2 py-3 border border-emerald-900 w-72">Luring</th>
                  <th className="px-2 py-3 border border-emerald-900 w-72">Daring</th>
                  <th className="px-2 py-3 border border-emerald-900 w-24">Estimasi Waktu</th>
                  <th className="px-2 py-3 border border-emerald-900 w-56">Sumber Pembelajaran</th>
                  <th className="px-2 py-3 border border-emerald-900 w-24">Bobot</th>
                </tr>
              </thead>
              <tbody>
                {rpsTable.map((row, idx) => (
                  <tr key={idx} className={idx % 2 === 0 ? 'bg-amber-50/30' : 'bg-white'}>
                    <td className="px-2 py-2 border border-emerald-300 text-center font-bold text-emerald-900">{row.minggu}</td>
                    <td className="px-1 py-1 border border-emerald-300">
                      <Textarea rows={2} value={row.subCPMK} onChange={v => updateRPS(idx, 'subCPMK', v)} className="text-xs" />
                    </td>
                    <td className="px-1 py-1 border border-emerald-300">
                      <Textarea rows={3} value={row.materi} onChange={v => updateRPS(idx, 'materi', v)} className="text-xs" />
                    </td>
                    <td className="px-1 py-1 border border-emerald-300">
                      <Textarea rows={5} value={row.luring} onChange={v => updateRPS(idx, 'luring', v)} className="text-xs" />
                    </td>
                    <td className="px-1 py-1 border border-emerald-300">
                      <Textarea rows={5} value={row.daring} onChange={v => updateRPS(idx, 'daring', v)} className="text-xs" />
                    </td>
                    <td className="px-1 py-1 border border-emerald-300">
                      <Input value={row.estimasiWaktu} onChange={v => updateRPS(idx, 'estimasiWaktu', v)} className="text-xs" />
                    </td>
                    <td className="px-1 py-1 border border-emerald-300">
                      {modulAjar[idx] ? (
                        <div className="flex flex-col gap-1">
                          <span className="text-xs text-emerald-700 font-semibold">Modul ajar tersedia</span>
                          <Btn size="sm" variant="soft" icon={FileText} onClick={() => setModal({type:'modul', index:idx, content: modulAjar[idx]})}>Lihat Modul</Btn>
                          <Btn size="sm" variant="ai" icon={Wand2} onClick={() => generateModulAjar(idx)}>Buat Ulang</Btn>
                        </div>
                      ) : (
                        <Btn size="sm" variant="ai" icon={Wand2} onClick={() => generateModulAjar(idx)}>Buat Modul Ajar AI</Btn>
                      )}
                    </td>
                    <td className="px-1 py-1 border border-emerald-300">
                      <Input value={row.bobotPenilaian} onChange={v => updateRPS(idx, 'bobotPenilaian', v)} placeholder="5%" className="text-xs" />
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-emerald-100">
                <tr>
                  <td colSpan={7} className="px-3 py-2 border border-emerald-300 text-right font-bold text-emerald-900">Total Bobot:</td>
                  <td className="px-2 py-2 border border-emerald-300 text-center font-bold text-emerald-900">
                    {rpsTable.reduce((sum, r) => {
                      const n = parseFloat(String(r.bobotPenilaian).replace('%', '').replace(',', '.'));
                      return sum + (isNaN(n) ? 0 : n);
                    }, 0)}%
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Card>
    </div>
  );

  const renderStep5 = () => (
    <div className="space-y-6 animate-fadeUp">
      <Card accent="emerald">
        <SectionTitle icon={BarChart3} accent="emerald">Tabel Komponen Penilaian</SectionTitle>
        <div className="flex gap-2 flex-wrap mb-4">
          <Btn variant="ai" icon={Wand2} onClick={generateKomponenTable}>Generate Tabel Komponen Penilaian</Btn>
          <Btn variant="ghost" icon={Plus} onClick={addKomponen}>Tambah Manual</Btn>
        </div>
        
        {komponenTable.length === 0 ? (
          <div className="text-center py-16 bg-emerald-50/50 rounded-xl border-2 border-dashed border-emerald-300">
            <BarChart3 size={56} className="mx-auto text-emerald-300 mb-3" />
            <p className="text-stone-600 italic">Klik tombol untuk generate tabel komponen penilaian sesuai dengan Tabel RPS</p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border-2 border-emerald-700 shadow-md">
            <table className="w-full text-xs min-w-[1600px]">
              <thead className="bg-emerald-800 text-amber-50">
                <tr>
                  <th className="px-2 py-3 border border-emerald-900 w-16 text-center">Mgg</th>
                  <th className="px-2 py-3 border border-emerald-900 w-40">Komponen Penilaian</th>
                  <th className="px-2 py-3 border border-emerald-900 w-56">Indikator Penilaian</th>
                  <th className="px-2 py-3 border border-emerald-900 w-56">Kriteria & Teknik</th>
                  <th className="px-2 py-3 border border-emerald-900 w-28">Formatif/Sumatif</th>
                  <th className="px-2 py-3 border border-emerald-900 w-44">CPL/CPMK/Sub-CPMK</th>
                  <th className="px-2 py-3 border border-emerald-900 w-20">Bobot %</th>
                  <th className="px-2 py-3 border border-emerald-900 w-56">Instrumen & Rubrik</th>
                  <th className="px-2 py-3 border border-emerald-900 w-12"></th>
                </tr>
              </thead>
              <tbody>
                {komponenTable.map((row, idx) => (
                  <tr key={row.id} className={idx % 2 === 0 ? 'bg-amber-50/30' : 'bg-white'}>
                    <td className="px-1 py-1 border border-emerald-300">
                      <Input value={row.minggu ?? ''} onChange={v => updateKomponen(row.id, 'minggu', v)} 
                        placeholder="-" className="text-xs text-center font-bold" />
                    </td>
                    <td className="px-1 py-1 border border-emerald-300">
                      <Select value={row.komponen} onChange={v => updateKomponen(row.id, 'komponen', v)}
                        options={[{value:'',label:'-- pilih --'}, ...identitas.komponenPenilaian.map(k=>({value:k,label:k}))]} />
                    </td>
                    <td className="px-1 py-1 border border-emerald-300">
                      <Textarea rows={3} value={row.indikator} onChange={v => updateKomponen(row.id, 'indikator', v)} className="text-xs" />
                    </td>
                    <td className="px-1 py-1 border border-emerald-300">
                      <Textarea rows={3} value={row.kriteria} onChange={v => updateKomponen(row.id, 'kriteria', v)} className="text-xs" />
                    </td>
                    <td className="px-1 py-1 border border-emerald-300">
                      <Select value={row.formatifSumatif} onChange={v => updateKomponen(row.id, 'formatifSumatif', v)} options={['Formatif','Sumatif']} />
                    </td>
                    <td className="px-1 py-1 border border-emerald-300">
                      <Textarea rows={3} value={row.cpl_cpmk_subcpmk} onChange={v => updateKomponen(row.id, 'cpl_cpmk_subcpmk', v)} className="text-xs" />
                    </td>
                    <td className="px-1 py-1 border border-emerald-300">
                      <Input value={row.bobot} onChange={v => updateKomponen(row.id, 'bobot', v)} 
                        placeholder={row.formatifSumatif === 'Formatif' ? '-' : '20%'} 
                        className="text-xs" />
                    </td>
                    <td className="px-1 py-1 border border-emerald-300">
                      {row.instrumen ? (
                        <div className="flex flex-col gap-1">
                          <span className="text-xs text-emerald-700 font-semibold">Instrumen tersedia</span>
                          <Btn size="sm" variant="soft" icon={FileText} onClick={() => setModal({type:'instrumen', index:idx, content:row.instrumen, id:row.id})}>Lihat</Btn>
                          <Btn size="sm" variant="ai" icon={Wand2} onClick={() => generateInstrumen(row.id)}>Buat Ulang</Btn>
                        </div>
                      ) : (
                        <Btn size="sm" variant="ai" icon={Wand2} onClick={() => generateInstrumen(row.id)}>Buat AI</Btn>
                      )}
                    </td>
                    <td className="px-1 py-1 border border-emerald-300 text-center">
                      <button onClick={() => removeKomponen(row.id)} className="text-red-600 hover:bg-red-50 p-1 rounded">
                        <Trash2 size={14} />
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-emerald-100">
                <tr>
                  <td colSpan={6} className="px-3 py-2 border border-emerald-300 text-right font-bold text-emerald-900">
                    Total Bobot Sumatif:
                  </td>
                  <td className="px-2 py-2 border border-emerald-300 text-center font-bold text-emerald-900">
                    {komponenTable.filter(k => k.formatifSumatif === 'Sumatif').reduce((s, k) => {
                      const n = parseFloat(String(k.bobot).replace('%','').replace(',','.'));
                      return s + (isNaN(n) ? 0 : n);
                    }, 0)}%
                  </td>
                  <td colSpan={2} className="border border-emerald-300"></td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
        
        {komponenTable.length > 0 && (
          <div className="mt-4 p-4 bg-amber-50 border-l-4 border-amber-500 rounded text-xs text-emerald-900">
            <Sparkles size={14} className="inline mr-1" />
            <b>Catatan:</b> Setiap baris merepresentasikan satu entri penilaian per minggu, tidak digabungkan walau jenisnya sama. Asesmen formatif tidak diberi bobot persentase. Total bobot semua baris sumatif harus 100%.
          </div>
        )}
      </Card>

      {(rpsTable.length > 0 || komponenTable.length > 0) && (
        <Card accent="amber">
          <SectionTitle icon={CheckCircle2} accent="amber">RPS Selesai</SectionTitle>
          <p className="text-sm text-stone-700 leading-relaxed">
            Selamat! Anda telah menyelesaikan penyusunan RPS untuk mata kuliah <b>{identitas.namaMatkul}</b>.
            Anda dapat kembali ke langkah sebelumnya untuk menyempurnakan, atau menggunakan tombol Salin pada modul ajar 
            dan instrumen rubrik untuk menempelkan ke dokumen Word Anda.
          </p>
        </Card>
      )}
    </div>
  );

  const renderCurrentStep = () => {
    switch (step) {
      case 1: return renderStep1();
      case 2: return renderStep2();
      case 3: return renderStep3();
      case 4: return renderStep4();
      case 5: return renderStep5();
      default: return null;
    }
  };

  const handleNext = () => {
    if (step === 1) {
      const err = validateStep1();
      if (err) { showToast(err, 'error'); return; }
    }
    if (step === 2 && (cpmkList.length === 0 || subCpmkList.length === 0)) {
      showToast('Buat CPMK dan Sub-CPMK dulu', 'error'); return;
    }
    setStep(Math.min(5, step + 1));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handlePrev = () => {
    setStep(Math.max(1, step - 1));
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  return (
    <div className="font-body min-h-screen bg-gradient-to-br from-amber-50 via-stone-50 to-emerald-50 batik-bg">
      {toast && <Toast {...toast} onClose={() => setToast(null)} />}
      {loading && <LoadingOverlay message={loading} />}

      <ApiKeyModal
        open={apiKeyOpen}
        forceSetup={!hasApiKey}
        onClose={() => setApiKeyOpen(false)}
        onSaved={({ ok, message }) => {
          setHasApiKey(Boolean(getStoredApiKey()));
          if (message) showToast(message, ok ? 'success' : 'error');
        }}
      />

      {modal && (
        <ContentModal 
          modal={modal} 
          onClose={() => setModal(null)} 
          onCopy={(text, title) => handleCopyToWord(text, title)}
          onDownload={(text, title) => handleDownloadAsDoc(text, title)}
          onSave={(newContent) => {
            if (modal.type === 'modul') {
              setModulAjar({ ...modulAjar, [modal.index]: newContent });
              setModal({ ...modal, content: newContent });
            } else if (modal.type === 'instrumen') {
              const newTable = komponenTable.map(k => k.id === modal.id ? { ...k, instrumen: newContent } : k);
              setKomponenTable(newTable);
              setInstrumenRubrik({ ...instrumenRubrik, [modal.id]: newContent });
              setModal({ ...modal, content: newContent });
            }
          }}
          identitas={identitas}
          rpsTable={rpsTable}
          komponenTable={komponenTable}
        />
      )}

      {/* HEADER */}
      <header className="bg-gradient-to-r from-emerald-900 via-emerald-800 to-emerald-900 text-amber-50 shadow-2xl relative overflow-hidden">
        <div className="absolute inset-0 opacity-10" style={{backgroundImage: 'repeating-linear-gradient(45deg, transparent, transparent 25px, rgba(251,191,36,0.3) 25px, rgba(251,191,36,0.3) 26px)'}}></div>
        <div className="absolute top-0 left-0 w-full h-1 bg-gradient-to-r from-amber-500 via-yellow-400 to-red-600"></div>
        <div className="absolute bottom-0 left-0 w-full h-1 bg-gradient-to-r from-red-600 via-yellow-400 to-amber-500"></div>
        
        {/* API KEY BUTTON (top-right) */}
        <button
          onClick={() => setApiKeyOpen(true)}
          className="absolute top-3 right-3 md:top-4 md:right-4 z-10 group flex items-center gap-2 px-3 py-2 rounded-lg bg-emerald-950/40 hover:bg-emerald-950/60 border border-amber-400/30 hover:border-amber-400/60 backdrop-blur-sm transition-all"
          title={hasApiKey ? 'Kelola API Key Anthropic' : 'API Key belum disetel — klik untuk mengisi'}
        >
          <div className="relative">
            <KeyRound size={16} className={hasApiKey ? 'text-amber-300' : 'text-amber-200'} />
            {!hasApiKey && (
              <span className="absolute -top-1 -right-1 w-2 h-2 rounded-full bg-red-500 animate-pulse" />
            )}
          </div>
          <span className="text-xs font-semibold text-amber-50 tracking-wide hidden sm:inline">
            {hasApiKey ? 'API Key' : 'Setel API Key'}
          </span>
        </button>

        <div className="max-w-7xl mx-auto px-5 md:px-8 py-5 md:py-6 relative">
          <div className="flex items-stretch gap-4 md:gap-6">
            {/* LOGO */}
            <div className="self-center w-20 h-20 md:w-24 md:h-24 lg:w-28 lg:h-28 flex-shrink-0 flex items-center justify-center">
              <img
                src={LOGO_SILIWANGI}
                alt="Logo Universitas Siliwangi"
                className="w-full h-full object-contain drop-shadow-[0_5px_14px_rgba(0,0,0,0.55)]"
              />
            </div>

            {/* VERTICAL DIVIDER */}
            <div className="hidden md:block w-px bg-gradient-to-b from-transparent via-amber-400/50 to-transparent flex-shrink-0"></div>

            {/* CONTENT */}
            <div className="flex-1 min-w-0 flex flex-col justify-center">
              {/* EYEBROW */}
              <div className="flex items-center gap-2 text-amber-300 leading-none">
                <span className="h-px w-4 md:w-6 bg-amber-400/70"></span>
                <span className="text-[10px] md:text-[11px] font-bold tracking-[0.35em] uppercase">
                  Universitas Siliwangi
                </span>
                <span className="h-px flex-1 max-w-[120px] bg-gradient-to-r from-amber-400/60 to-transparent"></span>
              </div>

              {/* TITLE + ITALIC SUBTITLE — SAME BASELINE ON LARGE SCREENS */}
              <div className="flex flex-wrap items-baseline gap-x-3 md:gap-x-4 gap-y-1 mt-1.5">
                <h1 className="font-display text-4xl sm:text-5xl md:text-5xl lg:text-6xl font-bold tracking-wider leading-none">
                  SI<span className="text-amber-400">-</span>OBE
                </h1>
                <p className="font-display italic text-amber-100 text-base sm:text-lg md:text-lg lg:text-xl font-medium leading-tight">
                  Sistem Informasi Otomatisasi Bahan ajar <span className="text-amber-400">&amp;</span> Evaluasi
                </p>
              </div>

              {/* HORIZONTAL DIVIDER */}
              <div className="h-px bg-gradient-to-r from-amber-500/70 via-amber-400/40 to-transparent my-2 md:my-2.5"></div>

              {/* INFO LINES — TIGHTLY PACKED */}
              <div className="space-y-1 md:space-y-1.5">
                <div className="flex items-center gap-2 text-amber-50">
                  <Award size={14} className="text-amber-300 flex-shrink-0" strokeWidth={2.25} />
                  <span className="text-[11px] sm:text-xs md:text-sm font-semibold tracking-wide leading-tight">
                    Lembaga Penjaminan Mutu dan Pengembangan Pembelajaran{' '}
                    <span className="text-amber-300 font-bold">(LPMPP)</span>
                  </span>
                </div>
                <div className="flex items-start gap-2 text-amber-100/85">
                  <Sparkles size={12} className="text-amber-400/80 flex-shrink-0 mt-[3px]" strokeWidth={2.25} />
                  <span className="text-[10px] sm:text-[11px] md:text-xs leading-snug">
                    Sistem penyusunan Rencana Pembelajaran Semester yang terstandarisasi, berbasis kecerdasan buatan, dan selaras dengan KKNI.
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </header>

      {/* STEP INDICATOR */}
      <div className="bg-white border-b-2 border-emerald-200 sticky top-0 z-30 shadow-sm">
        <div className="max-w-7xl mx-auto px-3 md:px-8 py-4 overflow-x-auto">
          <div className="flex items-center gap-2 md:gap-3 min-w-max">
            {STEPS.map((s, i) => {
              const Icon = s.icon;
              const isActive = step === s.id;
              const isDone = step > s.id;
              return (
                <React.Fragment key={s.id}>
                  <button
                    onClick={() => setStep(s.id)}
                    className={`flex items-center gap-2.5 md:gap-3 px-3 md:px-4 py-2.5 rounded-xl transition-all ${
                      isActive ? 'bg-emerald-800 text-amber-50 shadow-lg scale-105' :
                      isDone ? 'bg-emerald-100 text-emerald-800 hover:bg-emerald-200' :
                      'bg-stone-100 text-stone-500 hover:bg-stone-200'
                    }`}
                  >
                    <div className={`w-8 h-8 rounded-full flex items-center justify-center font-bold text-sm flex-shrink-0 ${
                      isActive ? 'bg-amber-500 text-emerald-900' :
                      isDone ? 'bg-emerald-700 text-amber-50' :
                      'bg-stone-300 text-stone-600'
                    }`}>
                      {isDone ? <CheckCircle2 size={16} /> : s.id}
                    </div>
                    <div className="text-left hidden sm:block">
                      <div className="text-xs font-bold tracking-wide leading-tight">{s.title}</div>
                      <div className="text-[10px] opacity-75 leading-tight">{s.subtitle}</div>
                    </div>
                  </button>
                  {i < STEPS.length - 1 && <ChevronRight size={16} className="text-stone-400 flex-shrink-0" />}
                </React.Fragment>
              );
            })}
          </div>
        </div>
      </div>

      {/* MAIN CONTENT */}
      <main className="max-w-7xl mx-auto px-4 md:px-8 py-8 pb-24">
        {renderCurrentStep()}

        {/* NAVIGATION */}
        <div className="mt-8 flex justify-between items-center pt-6 border-t-2 border-emerald-200">
          <Btn variant="ghost" size="lg" icon={ChevronLeft} onClick={handlePrev} disabled={step === 1}>
            Sebelumnya
          </Btn>
          <div className="text-sm text-stone-600 font-medium">
            Langkah <span className="text-emerald-800 font-bold">{step}</span> dari {STEPS.length}
          </div>
          <Btn variant="primary" size="lg" onClick={handleNext} disabled={step === 5} className="gap-2">
            Selanjutnya <ChevronRight size={18} />
          </Btn>
        </div>
      </main>

      {/* FOOTER */}
      <footer className="bg-emerald-950 text-amber-100 py-6 mt-8 relative overflow-hidden">
        <div className="absolute top-0 left-0 w-full h-px bg-gradient-to-r from-transparent via-amber-500/60 to-transparent"></div>
        <div className="max-w-7xl mx-auto px-4 md:px-8 text-center">
          <p className="text-xs tracking-wide">
            <span className="font-display font-bold text-amber-300">SI-OBE</span>
            <span className="mx-2 text-amber-500/60">|</span>
            Universitas Siliwangi
            <span className="mx-2 text-amber-500/60">|</span>
            Lembaga Penjaminan Mutu dan Pengembangan Pembelajaran (LPMPP)
          </p>
        </div>
      </footer>

      {/* WATERMARK - fixed credit badge, hidden during loading/modal */}
      {!loading && !modal && (
        <div
          className="fixed bottom-3 right-3 md:bottom-4 md:right-4 z-20 pointer-events-none select-none animate-fadeUp"
          aria-hidden="true"
        >
          <div className="bg-emerald-950/75 backdrop-blur-md border border-amber-500/40 px-3 py-1.5 md:px-4 md:py-2 rounded-full shadow-2xl">
            <div className="flex items-center gap-2 text-[9px] md:text-[11px] text-amber-50/90 tracking-wide font-medium whitespace-nowrap">
              <PenLine size={11} className="text-amber-400 flex-shrink-0" />
              <span>
                Dibuat oleh:{' '}
                <span className="font-bold text-amber-300">
                  Kapus Pengkajian dan Pengembangan Kurikulum
                </span>
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ============================================================================
// CPMK CARD COMPONENT
// ============================================================================
function CPMKCard({ cpmk, index, onUpdate, onRemove, cplOptions }) {
  return (
    <div className="bg-gradient-to-br from-emerald-50 to-amber-50/40 border-2 border-emerald-300 rounded-xl p-4 shadow-sm">
      <div className="flex justify-between items-start mb-3">
        <div className="flex items-center gap-2">
          <div className="w-9 h-9 rounded-lg bg-emerald-700 text-amber-50 flex items-center justify-center font-bold text-sm">
            {index + 1}
          </div>
          <Input value={cpmk.kode} onChange={v => onUpdate('kode', v)} className="font-bold w-32" />
        </div>
        <button onClick={onRemove} className="text-red-600 hover:bg-red-50 p-2 rounded-lg">
          <Trash2 size={16} />
        </button>
      </div>
      
      <Field label="Deskripsi CPMK">
        <Textarea rows={2} value={cpmk.deskripsi} onChange={v => onUpdate('deskripsi', v)} 
          placeholder="contoh: Mahasiswa mampu menganalisis prinsip-prinsip dasar..." />
      </Field>
      
      <div className="grid md:grid-cols-2 gap-3">
        <Field label="Induk CPL" hint="kode CPL yang menjadi induk">
          <Input value={cpmk.indukCPL} onChange={v => onUpdate('indukCPL', v)} placeholder="CPL-S1, CPL-KU2" />
        </Field>
        <div className="grid grid-cols-3 gap-2">
          <Field label="Kognitif (C)">
            <Select value={cpmk.kognitif || ''} onChange={v => onUpdate('kognitif', v)} 
              options={['','C1','C2','C3','C4','C5','C6']} />
          </Field>
          <Field label="Afektif (A)">
            <Select value={cpmk.afektif || ''} onChange={v => onUpdate('afektif', v)} 
              options={['','A1','A2','A3','A4','A5']} />
          </Field>
          <Field label="Psikomotor (P)">
            <Select value={cpmk.psikomotor || ''} onChange={v => onUpdate('psikomotor', v)} 
              options={['','P1','P2','P3','P4','P5']} />
          </Field>
        </div>
      </div>
      
      <div className="grid md:grid-cols-3 gap-3 mt-2">
        <Field label="Behavior (KKO)">
          <Input value={cpmk.behavior} onChange={v => onUpdate('behavior', v)} placeholder="menganalisis" />
        </Field>
        <Field label="Subject Matter">
          <Input value={cpmk.subject} onChange={v => onUpdate('subject', v)} placeholder="prinsip dasar..." />
        </Field>
        <Field label="Context">
          <Input value={cpmk.context} onChange={v => onUpdate('context', v)} placeholder="dalam kasus..." />
        </Field>
      </div>
      
      <div className="flex gap-1 mt-2 flex-wrap">
        {cpmk.kognitif && <Tag color="emerald">{cpmk.kognitif}</Tag>}
        {cpmk.afektif && <Tag color="amber">{cpmk.afektif}</Tag>}
        {cpmk.psikomotor && <Tag color="red">{cpmk.psikomotor}</Tag>}
      </div>
    </div>
  );
}

// ============================================================================
// SUB-CPMK CARD COMPONENT
// ============================================================================
function SubCPMKCard({ sub, index, onUpdate, onRemove, cpmkOptions }) {
  return (
    <div className="bg-gradient-to-br from-amber-50 to-emerald-50/40 border-2 border-amber-300 rounded-xl p-4 shadow-sm">
      <div className="flex justify-between items-start mb-3">
        <div className="flex items-center gap-2">
          <div className="w-9 h-9 rounded-lg bg-amber-500 text-emerald-900 flex items-center justify-center font-bold text-sm">
            {index + 1}
          </div>
          <Input value={sub.kode} onChange={v => onUpdate('kode', v)} className="font-bold w-36" />
        </div>
        <button onClick={onRemove} className="text-red-600 hover:bg-red-50 p-2 rounded-lg">
          <Trash2 size={16} />
        </button>
      </div>
      
      <Field label="Deskripsi Sub-CPMK">
        <Textarea rows={2} value={sub.deskripsi} onChange={v => onUpdate('deskripsi', v)} 
          placeholder="contoh: Mahasiswa mampu menjelaskan..." />
      </Field>
      
      <div className="grid md:grid-cols-2 gap-3">
        <Field label="Induk CPMK">
          <Select value={sub.indukCPMK} onChange={v => onUpdate('indukCPMK', v)}
            options={[{value:'',label:'-- pilih --'}, ...cpmkOptions.map(c => ({value:c.kode, label:c.kode}))]} />
        </Field>
        <div className="grid grid-cols-3 gap-2">
          <Field label="Kognitif">
            <Select value={sub.kognitif || ''} onChange={v => onUpdate('kognitif', v)} options={['','C1','C2','C3','C4','C5','C6']} />
          </Field>
          <Field label="Afektif">
            <Select value={sub.afektif || ''} onChange={v => onUpdate('afektif', v)} options={['','A1','A2','A3','A4','A5']} />
          </Field>
          <Field label="Psikomotor">
            <Select value={sub.psikomotor || ''} onChange={v => onUpdate('psikomotor', v)} options={['','P1','P2','P3','P4','P5']} />
          </Field>
        </div>
      </div>
      
      <div className="grid md:grid-cols-3 gap-3 mt-2">
        <Field label="Behavior">
          <Input value={sub.behavior} onChange={v => onUpdate('behavior', v)} placeholder="menjelaskan" />
        </Field>
        <Field label="Subject">
          <Input value={sub.subject} onChange={v => onUpdate('subject', v)} placeholder="konsep..." />
        </Field>
        <Field label="Context">
          <Input value={sub.context} onChange={v => onUpdate('context', v)} placeholder="dalam..." />
        </Field>
      </div>
      
      <div className="flex gap-1 mt-2 flex-wrap">
        {sub.kognitif && <Tag color="emerald">{sub.kognitif}</Tag>}
        {sub.afektif && <Tag color="amber">{sub.afektif}</Tag>}
        {sub.psikomotor && <Tag color="red">{sub.psikomotor}</Tag>}
      </div>
    </div>
  );
}

// ============================================================================
// CONTENT MODAL (for modul ajar & instrumen rubrik)
// ============================================================================
function ContentModal({ modal, onClose, onCopy, onDownload, onSave, identitas, rpsTable, komponenTable }) {
  const [editing, setEditing] = useState(false);
  const [editText, setEditText] = useState(modal.content);
  
  useEffect(() => { setEditText(modal.content); }, [modal.content]);
  
  const title = modal.type === 'modul' 
    ? `Modul Ajar - Minggu ${rpsTable[modal.index]?.minggu || ''} - ${identitas.namaMatkul}`
    : `Instrumen & Rubrik - ${komponenTable[modal.index]?.komponen || ''}`;
  
  return (
    <div className="fixed inset-0 bg-emerald-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl max-w-5xl w-full max-h-[90vh] flex flex-col border-t-4 border-amber-500 overflow-hidden">
        <div className="bg-gradient-to-r from-emerald-800 to-emerald-900 text-amber-50 p-5 flex justify-between items-start">
          <div>
            <h3 className="font-display text-2xl font-bold">{title}</h3>
            <p className="text-xs text-amber-200 mt-1">
              {modal.type === 'modul' ? 'Modul ajar lengkap untuk pertemuan ini' : 'Instrumen asesmen dan rubrik penilaian lengkap'}
            </p>
          </div>
          <button onClick={onClose} className="hover:bg-white/10 rounded-lg p-2">
            <X size={20} />
          </button>
        </div>
        
        <div className="p-5 overflow-y-auto flex-1 bg-stone-50">
          {editing ? (
            <Textarea rows={20} value={editText} onChange={setEditText} className="font-mono text-xs" />
          ) : (
            <div className="bg-white p-6 rounded-lg shadow-inner border border-emerald-200">
              <RenderAIContent text={modal.content} />
            </div>
          )}
        </div>
        
        <div className="bg-stone-100 border-t-2 border-emerald-200 p-4 flex flex-wrap gap-2 justify-end items-center">
          {editing ? (
            <>
              <Btn variant="ghost" onClick={() => { setEditText(modal.content); setEditing(false); }}>Batal</Btn>
              <Btn variant="primary" icon={Save} onClick={() => { onSave && onSave(editText); setEditing(false); }}>Simpan</Btn>
            </>
          ) : (
            <>
              <span className="text-xs text-stone-500 mr-auto italic hidden md:block">
                Salin = paste langsung ke Word | Unduh = simpan sebagai file .docx
              </span>
              <Btn variant="ghost" icon={Edit3} onClick={() => setEditing(true)}>Edit</Btn>
              <Btn variant="outline" icon={Download} onClick={() => onDownload && onDownload(modal.content, title)}>
                Unduh .docx
              </Btn>
              <Btn variant="gold" icon={Copy} onClick={() => onCopy(modal.content, title)}>
                Salin ke Word
              </Btn>
              <Btn variant="primary" onClick={onClose}>Tutup</Btn>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ============================================================================
// API KEY MODAL — dosen entry their own Anthropic API key (bring-your-own-key)
// ============================================================================
function ApiKeyModal({ open, onClose, onSaved, forceSetup }) {
  const [value, setValue] = useState('');
  const [show, setShow] = useState(false);
  const [existing, setExisting] = useState('');

  useEffect(() => {
    if (open) {
      const k = getStoredApiKey();
      setExisting(k);
      setValue(k);
      setShow(false);
    }
  }, [open]);

  if (!open) return null;

  const handleSave = () => {
    const trimmed = value.trim();
    if (!trimmed) return;
    if (!trimmed.startsWith('sk-ant-')) {
      onSaved?.({ ok: false, message: 'Format API key tidak valid. Key Anthropic dimulai dengan sk-ant-' });
      return;
    }
    saveApiKey(trimmed);
    onSaved?.({ ok: true, message: 'API key tersimpan di browser Anda.' });
    onClose();
  };

  const handleClear = () => {
    clearApiKey();
    setValue('');
    setExisting('');
    onSaved?.({ ok: true, message: 'API key dihapus dari browser.' });
  };

  return (
    <div className="fixed inset-0 bg-emerald-950/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl max-w-2xl w-full border-t-4 border-amber-500 overflow-hidden">
        <div className="bg-gradient-to-r from-emerald-800 to-emerald-900 text-amber-50 p-5 flex justify-between items-start">
          <div className="flex items-start gap-3">
            <div className="bg-amber-500 text-emerald-950 rounded-lg p-2">
              <KeyRound size={22} />
            </div>
            <div>
              <h3 className="font-display text-2xl font-bold">Konfigurasi API Key Anthropic</h3>
              <p className="text-xs text-amber-200 mt-1">Diperlukan untuk mengaktifkan fitur AI di SI-OBE</p>
            </div>
          </div>
          {!forceSetup && (
            <button onClick={onClose} className="hover:bg-white/10 rounded-lg p-2">
              <X size={20} />
            </button>
          )}
        </div>

        <div className="p-6 space-y-5">
          <div className="bg-amber-50 border-l-4 border-amber-500 rounded-r-lg p-4 text-sm text-emerald-900 leading-relaxed">
            <div className="flex items-start gap-2">
              <ShieldCheck size={18} className="text-emerald-700 flex-shrink-0 mt-0.5" />
              <div className="space-y-1">
                <p className="font-semibold">Mengapa harus pakai API key sendiri?</p>
                <p className="text-xs">
                  SI-OBE menggunakan model AI Claude dari Anthropic. Setiap panggilan AI memerlukan biaya
                  yang ditagihkan ke akun Anthropic pemilik key. Dengan pendekatan <i>bring-your-own-key</i>,
                  setiap dosen memakai akun masing-masing — UNSIL tidak menanggung biaya pemakaian dan
                  data RPS Anda tetap privat di browser.
                </p>
              </div>
            </div>
          </div>

          <div>
            <h4 className="font-semibold text-emerald-900 mb-2 text-sm">Cara mendapatkan API key:</h4>
            <ol className="list-decimal list-inside text-xs text-stone-700 space-y-1 ml-2">
              <li>Buka <a href="https://console.anthropic.com/" target="_blank" rel="noreferrer" className="text-emerald-700 underline inline-flex items-center gap-1 font-semibold">console.anthropic.com <ExternalLink size={11} /></a> lalu masuk / daftar (akun baru dapat kredit gratis untuk uji coba)</li>
              <li>Tambahkan metode pembayaran (kartu kredit / debit) di menu <i>Plans &amp; Billing</i></li>
              <li>Buka menu <i>API Keys</i>, klik <i>Create Key</i></li>
              <li>Salin key yang muncul (dimulai dengan <code className="bg-stone-200 px-1 rounded">sk-ant-</code>), lalu tempel di kolom di bawah</li>
            </ol>
          </div>

          <div>
            <label className="block text-sm font-semibold text-emerald-900 mb-2">API Key Anthropic</label>
            <div className="relative">
              <input
                type={show ? 'text' : 'password'}
                value={value}
                onChange={(e) => setValue(e.target.value)}
                placeholder="sk-ant-api03-xxxxxxxxxxxxxxxxxxxxxxxxxxxx"
                className="w-full pl-3 pr-12 py-3 text-sm font-mono border-2 border-emerald-200 rounded-lg focus:border-emerald-700 focus:ring-2 focus:ring-amber-300 focus:outline-none bg-white transition-all"
                autoComplete="off"
                spellCheck="false"
              />
              <button
                type="button"
                onClick={() => setShow((s) => !s)}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-2 text-stone-500 hover:text-emerald-700"
                title={show ? 'Sembunyikan' : 'Tampilkan'}
              >
                {show ? <EyeOff size={16} /> : <Eye size={16} />}
              </button>
            </div>
            {existing && (
              <p className="text-xs text-emerald-700 mt-2 flex items-center gap-1.5">
                <CheckCircle2 size={14} /> Key tersimpan: <code className="bg-emerald-50 px-1.5 py-0.5 rounded font-mono">{maskApiKey(existing)}</code>
              </p>
            )}
          </div>

          <div className="bg-stone-50 border border-stone-200 rounded-lg p-3 text-xs text-stone-600 leading-relaxed">
            <p>
              <b>Penyimpanan:</b> Key disimpan di <code>localStorage</code> browser perangkat ini saja, tidak dikirim ke
              server SI-OBE untuk disimpan. Saat fitur AI dipanggil, key diteruskan ke Anthropic melalui proxy server
              kemudian dihapus dari memori. Untuk keamanan ekstra, hapus key dari menu ini bila menggunakan komputer bersama.
            </p>
          </div>
        </div>

        <div className="bg-stone-100 border-t-2 border-emerald-200 p-4 flex flex-wrap gap-2 justify-end">
          {existing && (
            <button
              onClick={handleClear}
              className="px-4 py-2.5 text-sm rounded-lg font-medium text-red-700 hover:bg-red-50 border border-red-300 transition-all"
            >
              Hapus Key
            </button>
          )}
          {!forceSetup && (
            <button
              onClick={onClose}
              className="px-4 py-2.5 text-sm rounded-lg font-medium text-emerald-800 hover:bg-emerald-50 border border-emerald-300 transition-all"
            >
              Tutup
            </button>
          )}
          <button
            onClick={handleSave}
            disabled={!value.trim()}
            className="px-5 py-2.5 text-sm rounded-lg font-semibold bg-emerald-800 hover:bg-emerald-900 text-amber-50 shadow-md transition-all disabled:opacity-50 disabled:cursor-not-allowed inline-flex items-center gap-2"
          >
            <Save size={16} /> Simpan API Key
          </button>
        </div>
      </div>
    </div>
  );
}

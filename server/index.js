import express from 'express';
import cors from 'cors';
import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  Document,
  Packer,
  Paragraph,
  TextRun,
  HeadingLevel,
  AlignmentType,
  Table,
  TableRow,
  TableCell,
  WidthType,
  BorderStyle,
  ShadingType,
  PageOrientation
} from 'docx';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.join(__dirname, '..', '.env') });

const app = express();
app.use(cors());
app.use(express.json({ limit: '4mb' }));

const PORT = process.env.PORT || 3001;
const ANTHROPIC_VERSION = process.env.ANTHROPIC_VERSION || '2023-06-01';
const ANTHROPIC_URL = 'https://api.anthropic.com/v1/messages';

app.get('/api/health', (req, res) => {
  res.json({ ok: true, version: ANTHROPIC_VERSION });
});

// =============================================================================
// /api/ai — bring-your-own-key proxy
// =============================================================================
app.post('/api/ai', async (req, res) => {
  const { apiKey, model, max_tokens, messages, system, temperature } = req.body || {};

  if (!apiKey || typeof apiKey !== 'string' || !apiKey.startsWith('sk-ant-')) {
    return res.status(401).json({
      error: {
        type: 'missing_api_key',
        message: 'API key Anthropic belum diisi atau formatnya tidak valid. Klik ikon kunci di pojok kanan atas untuk menyetel API key Anda.'
      }
    });
  }
  if (!model || !messages) {
    return res.status(400).json({
      error: { type: 'invalid_request', message: 'Field "model" dan "messages" wajib diisi.' }
    });
  }

  try {
    const payload = { model, max_tokens: max_tokens ?? 4000, messages };
    if (system) payload.system = system;
    if (typeof temperature === 'number') payload.temperature = temperature;

    const upstream = await fetch(ANTHROPIC_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': apiKey,
        'anthropic-version': ANTHROPIC_VERSION
      },
      body: JSON.stringify(payload)
    });

    const text = await upstream.text();
    res.status(upstream.status);
    res.setHeader('Content-Type', upstream.headers.get('content-type') || 'application/json');
    res.send(text);
  } catch (err) {
    // Pastikan tidak pernah log API key
    console.error('[/api/ai] proxy error:', err?.message || 'unknown');
    res.status(502).json({
      error: { type: 'upstream_error', message: err?.message || 'Gagal menghubungi Anthropic API' }
    });
  }
});

// =============================================================================
// /api/export-docx — generate real Microsoft Word .docx file
// =============================================================================

const HEX = { darkGreen: '064E3B', mediumGreen: '047857', lightYellow: 'FEFCE8', white: 'FFFFFF', black: '000000' };

const isTableSeparator = (cells) => cells.every((c) => /^[-:\s]+$/.test(c));

const parseLineToParagraph = (line) => {
  const trimmed = line.trim();
  if (!trimmed) return new Paragraph({ children: [new TextRun(' ')], spacing: { after: 80 } });

  if (/^\d+[.)]\s/.test(trimmed)) {
    return new Paragraph({
      children: [new TextRun({ text: trimmed, size: 22 })],
      indent: { left: 360 },
      alignment: AlignmentType.JUSTIFIED,
      spacing: { after: 80, line: 300 }
    });
  }
  if (/^[a-z][.)]\s/i.test(trimmed)) {
    return new Paragraph({
      children: [new TextRun({ text: trimmed, size: 22 })],
      indent: { left: 560 },
      alignment: AlignmentType.JUSTIFIED,
      spacing: { after: 80, line: 300 }
    });
  }
  if (trimmed.startsWith('-')) {
    return new Paragraph({
      children: [new TextRun({ text: trimmed.slice(1).trim(), size: 22 })],
      bullet: { level: 0 },
      alignment: AlignmentType.JUSTIFIED,
      spacing: { after: 80, line: 300 }
    });
  }
  if (
    trimmed === trimmed.toUpperCase() &&
    trimmed.length > 2 &&
    trimmed.length < 80 &&
    /[A-Z]/.test(trimmed) &&
    !/^\d/.test(trimmed)
  ) {
    return new Paragraph({
      children: [new TextRun({ text: trimmed, bold: true, color: HEX.mediumGreen, size: 28 })],
      heading: HeadingLevel.HEADING_2,
      spacing: { before: 280, after: 120 }
    });
  }
  return new Paragraph({
    children: [new TextRun({ text: trimmed, size: 22 })],
    alignment: AlignmentType.JUSTIFIED,
    spacing: { after: 120, line: 300 }
  });
};

const buildTable = (rows) => {
  const border = { style: BorderStyle.SINGLE, size: 4, color: HEX.darkGreen };
  const allBorders = { top: border, bottom: border, left: border, right: border, insideHorizontal: border, insideVertical: border };

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    borders: allBorders,
    rows: rows.map((cells, rIdx) => {
      const isHeader = rIdx === 0;
      const isAlt = rIdx % 2 === 1;
      return new TableRow({
        tableHeader: isHeader,
        children: cells.map(
          (cell) =>
            new TableCell({
              shading: isHeader
                ? { type: ShadingType.CLEAR, color: 'auto', fill: HEX.darkGreen }
                : isAlt
                  ? { type: ShadingType.CLEAR, color: 'auto', fill: HEX.lightYellow }
                  : undefined,
              children: [
                new Paragraph({
                  children: [
                    new TextRun({
                      text: cell,
                      bold: isHeader,
                      color: isHeader ? HEX.white : HEX.black,
                      size: 20
                    })
                  ]
                })
              ],
              margins: { top: 100, bottom: 100, left: 120, right: 120 }
            })
        )
      });
    })
  });
};

const textToDocxBlocks = (text, title) => {
  const blocks = [];
  if (title) {
    blocks.push(
      new Paragraph({
        children: [
          new TextRun({ text: title, bold: true, color: HEX.darkGreen, size: 36 })
        ],
        heading: HeadingLevel.HEADING_1,
        spacing: { after: 240 },
        border: {
          bottom: { color: HEX.darkGreen, space: 4, style: BorderStyle.SINGLE, size: 12 }
        }
      })
    );
  }

  const lines = String(text || '').split('\n');
  let tableBuffer = [];

  const flushTable = () => {
    if (tableBuffer.length === 0) return;
    blocks.push(buildTable(tableBuffer));
    blocks.push(new Paragraph({ children: [new TextRun(' ')], spacing: { after: 100 } }));
    tableBuffer = [];
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.startsWith('|') && trimmed.endsWith('|') && trimmed.length > 2) {
      const cells = trimmed.slice(1, -1).split('|').map((c) => c.trim());
      if (isTableSeparator(cells)) continue;
      tableBuffer.push(cells);
    } else {
      flushTable();
      blocks.push(parseLineToParagraph(line));
    }
  }
  flushTable();
  return blocks;
};

app.post('/api/export-docx', async (req, res) => {
  try {
    const { text, title, orientation } = req.body || {};
    if (!text) return res.status(400).json({ error: 'text wajib diisi' });

    const blocks = textToDocxBlocks(text, title);
    const safeOrientation =
      orientation === 'landscape' ? PageOrientation.LANDSCAPE : PageOrientation.PORTRAIT;

    const doc = new Document({
      creator: 'SI-OBE — LPMPP Universitas Siliwangi',
      title: title || 'Dokumen RPS',
      description: 'Generated by SI-OBE',
      styles: {
        default: {
          document: { run: { font: 'Calibri', size: 22 } }
        }
      },
      sections: [
        {
          properties: {
            page: {
              size: { orientation: safeOrientation },
              margin: { top: 1440, right: 1440, bottom: 1440, left: 1440 }
            }
          },
          children: blocks
        }
      ]
    });

    const buffer = await Packer.toBuffer(doc);
    const safeName = (title || 'dokumen').replace(/[^a-zA-Z0-9 _.-]/g, '_').slice(0, 80);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    res.setHeader('Content-Disposition', `attachment; filename="${safeName}.docx"`);
    res.send(buffer);
  } catch (err) {
    console.error('[/api/export-docx] error:', err);
    res.status(500).json({ error: err?.message || 'Gagal membuat file .docx' });
  }
});

// =============================================================================
// Static files (production build)
// =============================================================================
const distPath = path.join(__dirname, '..', 'dist');
app.use(express.static(distPath));
app.get('*', (req, res, next) => {
  if (req.path.startsWith('/api/')) return next();
  res.sendFile(path.join(distPath, 'index.html'), (err) => {
    if (err) next();
  });
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[SI-OBE server] listening on port ${PORT}`);
});

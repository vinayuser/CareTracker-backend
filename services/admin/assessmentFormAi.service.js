const path = require('path');

const ALLOWED_FIELD_TYPES = new Set([
  'text',
  'textarea',
  'number',
  'date',
  'select',
  'radio',
  'checkbox',
  'signature',
  'file',
  'paragraph',
  'heading',
  'phone',
  'email',
]);

const FIELD_TYPE_ALIASES = {
  tel: 'phone',
  telephone: 'phone',
  mobile: 'phone',
  cell: 'phone',
  fax: 'phone',
  upload: 'file',
  attachment: 'file',
  document: 'file',
  file_upload: 'file',
  image: 'file',
  static: 'paragraph',
  instruction: 'paragraph',
  instructions: 'paragraph',
  help: 'paragraph',
  note: 'paragraph',
  text_block: 'paragraph',
  legal: 'paragraph',
  title: 'heading',
  subheading: 'heading',
};

const DISPLAY_ONLY_TYPES = new Set(['paragraph', 'heading']);
const FULL_WIDTH_TYPES = new Set(['textarea', 'signature', 'file', 'paragraph', 'heading']);
const CHUNK_CHAR_LIMIT = 2800;
const GROQ_CALL_GAP_MS = 700;
const COVERAGE_MIN = 0.62;

const looksLikeFileField = (label, key) => /attach|upload|supporting (file|document)|scan of|copy of/i.test(`${label || ''} ${key || ''}`);
const looksLikePhoneField = (label, key) => /\b(phone|cell|fax|telephone|mobile)\b/i.test(`${label || ''} ${key || ''}`);
const looksLikeEmailField = (label, key) => /\bemail\b/i.test(`${label || ''} ${key || ''}`);

const slugKey = (value, fallback) => {
  const cleaned = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 48);
  return cleaned || fallback;
};

const normalizeFormSchema = (raw = {}) => {
  const inputSections = Array.isArray(raw?.sections) ? raw.sections : [];
  const usedKeys = new Set();

  const sections = inputSections.map((sec, sIdx) => {
    const rawFields = Array.isArray(sec?.fields) ? sec.fields : [];
    const fields = rawFields.map((f, fIdx) => {
      const rawType = String(f?.type || '').toLowerCase().trim();
      let type = ALLOWED_FIELD_TYPES.has(rawType)
        ? rawType
        : (FIELD_TYPE_ALIASES[rawType] || 'text');
      if (type === 'text' && looksLikeFileField(f?.label, f?.key)) type = 'file';
      if (type === 'text' && looksLikePhoneField(f?.label, f?.key)) type = 'phone';
      if (type === 'text' && looksLikeEmailField(f?.label, f?.key)) type = 'email';
      const displayText = String(f?.text || f?.content || f?.label || '').trim();
      let key = slugKey(f?.key || f?.label || displayText, `field_${sIdx + 1}_${fIdx + 1}`);
      let suffix = 2;
      while (usedKeys.has(key)) {
        key = `${slugKey(f?.key || f?.label || displayText, `field_${sIdx + 1}_${fIdx + 1}`)}_${suffix}`;
        suffix += 1;
      }
      usedKeys.add(key);

      const options = ['select', 'radio', 'checkbox'].includes(type)
        ? (Array.isArray(f?.options) ? f.options : [])
          .map((opt) => String(opt || '').trim())
          .filter(Boolean)
        : [];

      const label = DISPLAY_ONLY_TYPES.has(type)
        ? String(f?.label || displayText || `Field ${fIdx + 1}`).trim()
        : String(f?.label || `Field ${fIdx + 1}`).trim();

      return {
        key,
        label,
        text: DISPLAY_ONLY_TYPES.has(type) ? (displayText || label) : '',
        type,
        required: DISPLAY_ONLY_TYPES.has(type) ? false : Boolean(f?.required),
        placeholder: DISPLAY_ONLY_TYPES.has(type) ? '' : String(f?.placeholder || '').trim(),
        options: ['select', 'radio', 'checkbox'].includes(type) && options.length === 0
          ? (type === 'checkbox' ? ['Yes'] : ['Yes', 'No'])
          : options,
        width: (() => {
          if (FULL_WIDTH_TYPES.has(type) || f?.fullWidth || f?.width === 'full') return 'full';
          if (f?.width === 'third') return 'third';
          return 'half';
        })(),
        fullWidth: Boolean(f?.fullWidth || f?.width === 'full' || FULL_WIDTH_TYPES.has(type)),
      };
    });

    return {
      id: String(sec?.id || `sec_${sIdx + 1}`).trim(),
      title: String(sec?.title || `Section ${sIdx + 1}`).trim(),
      subtitle: String(sec?.subtitle || '').trim(),
      fields,
    };
  }).filter((sec) => sec.fields.length > 0 || sec.title);

  return {
    sections: sections.length ? sections : [
      {
        id: 'sec_1',
        title: 'General Information',
        subtitle: '',
        fields: [
          { key: 'client_name', label: 'Client Name', type: 'text', required: false, placeholder: '', options: [], fullWidth: false },
        ],
      },
    ],
  };
};

const parseJsonContent = (content = '') => {
  let text = String(content || '').trim();
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  }
  return JSON.parse(text);
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const groqRetryMs = (errText, attempt) => {
  const match = String(errText || '').match(/try again in ([\d.]+)s/i);
  if (match) return Math.ceil(Number(match[1]) * 1000) + 400;
  return Math.min(12000, 1500 * (attempt + 1));
};

const callGroqJson = async ({ systemPrompt, userPrompt }) => {
  const apiKey = String(process.env.GROQ_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('GROQ_API_KEY is not configured on the server');
  }
  const model = String(process.env.GROQ_MODEL || 'openai/gpt-oss-120b').trim();

  let lastError = 'Groq API error';
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      signal: AbortSignal.timeout(90000),
      body: JSON.stringify({
        model,
        temperature: 0.1,
        max_tokens: 4000,
        response_format: { type: 'json_object' },
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
      }),
    });

    if (response.status === 429) {
      lastError = await response.text();
      await sleep(groqRetryMs(lastError, attempt));
      continue;
    }

    if (!response.ok) {
      const errText = await response.text();
      throw new Error(errText || `Groq API error (${response.status})`);
    }

    const json = await response.json();
    const content = json?.choices?.[0]?.message?.content;
    if (!content) throw new Error('Groq returned an empty response');
    return parseJsonContent(content);
  }

  throw new Error(lastError || 'Groq rate limit reached. Please try extracting the form again.');
};

const pageText = (page) => {
  if (!page) return '';
  if (typeof page === 'string') return page.trim();
  return String(page.text || '').trim();
};

const isPageChrome = (line = '') => {
  const value = String(line || '').replace(/\s+/g, ' ').trim();
  if (!value) return true;
  if (/^page\s+\d+/i.test(value)) return true;
  if (/all rights reserved/i.test(value) && value.length < 90) return true;
  if (/phone:.*fax:/i.test(value) && /email:/i.test(value)) return true;
  if (/^\d+\s*\/\s*[A-Z0-9.-]+/i.test(value) && /page/i.test(value)) return true;
  return false;
};

const cleanPartText = (text = '') => String(text || '')
  .split('\n')
  .filter((line) => !isPageChrome(line))
  .join('\n')
  .trim();

const looksLikeHeadingLine = (line = '') => {
  const value = String(line || '').replace(/\t+/g, ' ').replace(/\s+/g, ' ').trim();
  if (value.length < 4 || value.length > 70) return false;
  if (!/[A-Z]{3,}/.test(value)) return false;
  return /^[A-Z0-9][A-Z0-9 /&'-]+$/.test(value);
};

const splitTextByHeadings = (text, prefix) => {
  const lines = String(text || '').split('\n');
  const groups = [];
  let current = [];
  lines.forEach((line) => {
    if (looksLikeHeadingLine(line) && current.some((item) => item.trim())) {
      groups.push(current.join('\n').trim());
      current = [line];
    } else {
      current.push(line);
    }
  });
  if (current.some((item) => item.trim())) groups.push(current.join('\n').trim());
  if (groups.length < 2) return [{ label: prefix, text: String(text || '').trim() }];

  const chunks = [];
  let bucket = '';
  groups.forEach((group) => {
    const next = bucket ? `${bucket}\n${group}` : group;
    if (bucket && next.length > CHUNK_CHAR_LIMIT) {
      chunks.push(bucket);
      bucket = group;
    } else {
      bucket = next;
    }
  });
  if (bucket) chunks.push(bucket);
  return chunks.map((chunk, idx) => ({
    label: chunks.length === 1 ? prefix : `${prefix} part ${idx + 1}`,
    text: chunk,
  }));
};

const splitTextIntoChunks = (text, prefix) => {
  const source = cleanPartText(text);
  if (!source) return [];
  if (source.length <= CHUNK_CHAR_LIMIT) {
    return [{ label: prefix, text: source }];
  }
  return splitTextByHeadings(source, prefix);
};

const extractDocumentParts = async (file) => {
  if (!file || !file.buffer) {
    throw new Error('Please upload a PDF or DOCX file');
  }
  const ext = path.extname(file.originalname || '').toLowerCase();
  const mime = String(file.mimetype || '').toLowerCase();

  if (ext === '.pdf' || mime === 'application/pdf') {
    const { PDFParse } = require('pdf-parse');
    const parser = new PDFParse({ data: file.buffer });
    try {
      const parsed = await parser.getText();
      const pages = Array.isArray(parsed?.pages) ? parsed.pages : [];
      const parts = pages.flatMap((page, idx) => splitTextIntoChunks(pageText(page), `Page ${page?.num || idx + 1}`));
      if (parts.length) return parts;
      return splitTextIntoChunks(parsed?.text, 'Document');
    } finally {
      await parser.destroy();
    }
  }

  if (
    ext === '.docx'
    || mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    const mammoth = require('mammoth');
    const result = await mammoth.extractRawText({ buffer: file.buffer });
    return splitTextIntoChunks(result?.value, 'Document');
  }

  throw new Error('Unsupported file type. Please upload a PDF or DOCX file.');
};

const SCHEMA_GUIDE = `Return ONLY valid JSON with this exact shape:
{
  "title": "Full form title",
  "short": "Short title (<= 30 chars)",
  "description": "One-sentence summary of the form",
  "sections": [
    {
      "id": "sec_1",
      "title": "Section heading",
      "subtitle": "Optional helper text",
      "fields": [
        {
          "key": "snake_case_key",
          "label": "Field label",
          "text": "Full paragraph or heading text when type is paragraph or heading",
          "type": "text | textarea | number | date | phone | email | select | radio | checkbox | signature | file | paragraph | heading",
          "required": false,
          "placeholder": "",
          "options": ["Only for select, radio, checkbox"],
          "width": "half | third | full",
          "fullWidth": false
        }
      ]
    }
  ]
}`;

const EXTRACT_SYSTEM_PROMPT = `You convert one part of a homecare / healthcare assessment document into a detailed fillable web form schema.
Capture EVERY item in this part. Do not skip later lines, table rows, checkboxes, signature lines, or instructional paragraphs.
This part may use two columns side by side. Create a separate section for EACH column heading.
Keep numbered table rows as separate fields, for example Diagnosis 1 through Diagnosis 10, Medication 1 Name, Medication 1 Dose, Medication 1 Frequency, Allergy 1, Reaction 1.
If the page shows empty numbered rows, still create a fillable field for every row number.
Group related fields into logical sections that match the document headings.
Use "signature" for signature lines, "date" for dates, "phone" for phone numbers, "email" for email addresses, "radio" for Yes/No or single-choice items, "checkbox" for multi-select lists, "textarea" for long notes/comments, "file" when the form asks to attach, upload, or enclose a document/photo, and "text" for short inputs.
Use "heading" for visible section titles that should appear in the form, and "paragraph" for instructions, legal text, notices, questions written as full sentences, and other non-fillable paragraphs. Put the FULL original wording in "text".
If a sentence asks a question and also has Yes/No, keep the full sentence as a paragraph and add a separate Yes/No radio. If the form says "If yes, please briefly describe", add a textarea for that description.
Include every numbered table row shown on the page, including later rows such as 6 through 10.
Do not invent fields that are not in this part. Do not summarize or collapse repeating rows into one textarea. Do not stop after the first column or first half of the page.
${SCHEMA_GUIDE}`;

let lastGroqAt = 0;

const waitForGroqGap = async () => {
  const wait = GROQ_CALL_GAP_MS - (Date.now() - lastGroqAt);
  if (wait > 0) await sleep(wait);
};

const extractChunk = async ({ fileName, part, index, total, missing = [] }) => {
  await waitForGroqGap();
  const missingNote = missing.length
    ? `\nThe previous extraction missed these items. Include every one of them this time: ${missing.join(', ')}.`
    : '';
  const userPrompt = `File name: ${fileName}
This is part ${index + 1} of ${total}: ${part.label}
Extract every field, checkbox, table row, signature, heading, and paragraph from THIS PART only.
If this part has two columns, extract BOTH columns completely.${missingNote}

Document text:
${part.text}`;

  const started = Date.now();
  console.info(`[form-extract] ${part.label} start (${part.text.length} chars)`);
  try {
    const result = await callGroqJson({
      systemPrompt: EXTRACT_SYSTEM_PROMPT,
      userPrompt,
    });
    lastGroqAt = Date.now();
    console.info(`[form-extract] ${part.label} done in ${Date.now() - started}ms, sections=${(result?.sections || []).length}`);
    return result;
  } catch (err) {
    lastGroqAt = Date.now();
    console.info(`[form-extract] ${part.label} failed in ${Date.now() - started}ms: ${err.message}`);
    throw err;
  }
};

const schemaHaystack = (result = {}) => {
  const sections = Array.isArray(result?.sections) ? result.sections : [];
  return sections.map((section) => {
    const fields = Array.isArray(section?.fields) ? section.fields : [];
    return [
      section?.title,
      section?.subtitle,
      ...fields.map((field) => [field?.label, field?.text, field?.type, ...(field?.options || [])].join(' ')),
    ].join(' ');
  }).join(' ').toLowerCase();
};

const STOP_TOKENS = new Set([
  'about', 'after', 'again', 'client', 'other', 'please', 'phone', 'address',
  'their', 'there', 'these', 'those', 'which', 'would', 'should', 'years',
  'within', 'where', 'with', 'from', 'that', 'this', 'have', 'been',
]);

const sourceNeedles = (text = '') => {
  const needles = new Set();
  String(text).split('\n').forEach((line) => {
    const cleaned = String(line || '').replace(/\t+/g, ' ').replace(/\s+/g, ' ').trim();
    if (!cleaned) return;
    if (looksLikeHeadingLine(cleaned)) {
      cleaned.split(' ').forEach((word) => {
        const token = word.toLowerCase().replace(/[^a-z]/g, '');
        if (token.length >= 4 && !STOP_TOKENS.has(token)) needles.add(token);
      });
    }
    const labelMatches = cleaned.match(/[A-Za-z][A-Za-z0-9 /'-]{2,40}:/g) || [];
    labelMatches.forEach((label) => {
      label.replace(/:$/, '').toLowerCase().split(/\s+/).forEach((word) => {
        const token = word.replace(/[^a-z]/g, '');
        if (token.length >= 4 && !STOP_TOKENS.has(token)) needles.add(token);
      });
    });
  });
  if (/signature/i.test(text)) needles.add('signature');
  if (/diagnos/i.test(text)) needles.add('diagnos');
  if (/medication/i.test(text)) needles.add('medic');
  if (/allerg/i.test(text)) needles.add('allerg');
  if (/paragraph|pertinent|welfare|please briefly/i.test(text)) needles.add('pertinent');
  return [...needles];
};

const missingNeedles = (sourceText, result) => {
  const haystack = schemaHaystack(result);
  if (!haystack) return sourceNeedles(sourceText);
  return sourceNeedles(sourceText).filter((needle) => !haystack.includes(needle));
};

const coverageRatio = (sourceText, result) => {
  const needles = sourceNeedles(sourceText);
  if (!needles.length) return schemaHaystack(result) ? 1 : 0;
  const missing = missingNeedles(sourceText, result);
  return (needles.length - missing.length) / needles.length;
};

const splitPartByHeadings = (part) => {
  const chunks = splitTextByHeadings(part.text, part.label);
  if (chunks.length >= 2) return chunks;
  const lines = String(part.text || '').split('\n').filter((line) => line.trim());
  if (lines.length < 8) return [part];
  const mid = Math.ceil(lines.length / 2);
  return [
    { label: `${part.label} a`, text: lines.slice(0, mid).join('\n') },
    { label: `${part.label} b`, text: lines.slice(mid).join('\n') },
  ].filter((item) => item.text.trim());
};

const extractPartSmart = async ({ fileName, part, index, total }) => {
  const result = await extractChunk({ fileName, part, index, total });
  const missing = missingNeedles(part.text, result);
  const coverage = coverageRatio(part.text, result);
  console.info(`[form-extract] ${part.label} coverage=${coverage.toFixed(2)} missing=${missing.slice(0, 8).join(',') || 'none'}`);
  if (coverage >= COVERAGE_MIN || missing.length <= 1) return [result];

  try {
    const retry = await extractChunk({
      fileName,
      part,
      index,
      total,
      missing: missing.slice(0, 12),
    });
    const retryCoverage = coverageRatio(part.text, retry);
    console.info(`[form-extract] ${part.label} retry coverage=${retryCoverage.toFixed(2)}`);
    return [retryCoverage >= coverage ? retry : result];
  } catch (err) {
    console.info(`[form-extract] ${part.label} retry skipped: ${err.message}`);
    return [result];
  }
};

const cleanExtractedTitle = (value, fallback) => String(value || fallback || 'Custom Form')
  .replace(/\s*[-:]\s*part\s*\d+\s*$/i, '')
  .trim();

const mergeExtractedParts = (results = []) => {
  const merged = {
    title: '',
    short: '',
    description: '',
    sections: [],
  };

  const findSection = (title) => {
    const key = String(title || '').trim().toLowerCase();
    if (!key) return null;
    return merged.sections.find((section) => String(section?.title || '').trim().toLowerCase() === key) || null;
  };

  results.forEach((result) => {
    if (!merged.title && result?.title) merged.title = cleanExtractedTitle(result.title);
    if (!merged.short && result?.short) merged.short = cleanExtractedTitle(result.short);
    if (!merged.description && result?.description) merged.description = result.description;
    (Array.isArray(result?.sections) ? result.sections : []).forEach((section) => {
      const existing = findSection(section?.title);
      if (!existing) {
        merged.sections.push({
          ...section,
          fields: Array.isArray(section?.fields) ? [...section.fields] : [],
        });
        return;
      }
      const seen = new Set(
        (existing.fields || []).map((field) => `${field?.type || ''}|${String(field?.label || field?.text || '').trim().toLowerCase()}`),
      );
      (Array.isArray(section?.fields) ? section.fields : []).forEach((field) => {
        const stamp = `${field?.type || ''}|${String(field?.label || field?.text || '').trim().toLowerCase()}`;
        if (seen.has(stamp)) return;
        seen.add(stamp);
        existing.fields.push(field);
      });
      if (!existing.subtitle && section?.subtitle) existing.subtitle = section.subtitle;
    });
  });

  return merged;
};

const normalizeMatchText = (value = '') => String(value || '')
  .toLowerCase()
  .replace(/[₂]/g, '2')
  .replace(/[^a-z0-9]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

const schemaTextHaystack = (schema = {}) => {
  const sections = Array.isArray(schema?.sections) ? schema.sections : [];
  return normalizeMatchText(sections.map((section) => {
    const fields = Array.isArray(section?.fields) ? section.fields : [];
    return [
      section?.title,
      section?.subtitle,
      ...fields.map((field) => [field?.label, field?.text, ...(field?.options || [])].join(' ')),
    ].join(' ');
  }).join(' '));
};

const textAlreadyCaptured = (haystack, value) => {
  const needle = normalizeMatchText(value);
  if (!needle) return true;
  if (haystack.includes(needle)) return true;
  return needle.length >= 12 && haystack.split(' ').length > 0 && haystack.includes(needle.slice(0, 18));
};

const findOrCreateSection = (schema, title) => {
  const wanted = String(title || '').trim();
  const key = wanted.toLowerCase();
  let section = schema.sections.find((item) => String(item.title || '').trim().toLowerCase() === key);
  if (!section && key) {
    section = schema.sections.find((item) => String(item.title || '').toLowerCase().includes(key) || key.includes(String(item.title || '').toLowerCase()));
  }
  if (section) return section;
  section = {
    id: `sec_${schema.sections.length + 1}`,
    title: wanted || 'Additional Information',
    subtitle: '',
    fields: [],
  };
  schema.sections.push(section);
  return section;
};

const sourceMaxRowNumber = (text = '') => {
  const nums = String(text).match(/(?:^|\s)(\d{1,2})(?=\s|$)/g) || [];
  const values = nums.map((item) => Number(String(item).trim())).filter((n) => n >= 1 && n <= 15);
  return values.length ? Math.max(...values) : 0;
};

const expandNumberedSeries = (schema, sourceText) => {
  const maxRow = sourceMaxRowNumber(sourceText);
  if (maxRow < 6) return;

  schema.sections.forEach((section) => {
    const fields = Array.isArray(section.fields) ? section.fields : [];
    const series = new Map();
    fields.forEach((field, idx) => {
      const match = String(field.label || '').match(/^(Diagnosis|Medication|Allergy|Reaction)\s+(\d+)(.*)$/i);
      if (!match) return;
      const family = `${match[1].toLowerCase()}|${String(match[3] || '').trim().toLowerCase()}`;
      if (!series.has(family)) series.set(family, []);
      series.get(family).push({ idx, num: Number(match[2]), field, suffix: match[3] || '', prefix: match[1] });
    });

    series.forEach((rows) => {
      const prefix = rows[0].prefix;
      if (!/diagnosis|medication/i.test(prefix)) return;
      const maxHave = Math.max(...rows.map((row) => row.num));
      if (maxHave < 3 || maxHave >= maxRow) return;
      const template = rows[rows.length - 1].field;
      for (let n = maxHave + 1; n <= maxRow; n += 1) {
        fields.push({
          ...template,
          key: `${slugKey(prefix, 'row')}_${n}${slugKey(rows[0].suffix, '') ? `_${slugKey(rows[0].suffix, '')}` : ''}`,
          label: `${prefix} ${n}${rows[0].suffix || ''}`,
        });
      }
    });
    section.fields = fields;
  });
};

const injectSourceParagraphs = (schema, sourceText) => {
  const haystack = schemaTextHaystack(schema);
  const joined = String(sourceText || '').replace(/\n(?=[a-z])/g, ' ');
  const sentences = joined.match(/[A-Z][^?\n]{45,220}\?/g) || [];
  sentences.forEach((sentence) => {
    const text = sentence.replace(/\s+/g, ' ').trim();
    const alreadyParagraph = (schema.sections || []).some((section) => (section.fields || []).some((field) => (
      field.type === 'paragraph' && String(field.text || field.label || '').toLowerCase().includes(text.slice(0, 40).toLowerCase())
    )));
    if (alreadyParagraph) return;

    let host = null;
    schema.sections.forEach((section) => {
      (section.fields || []).forEach((field) => {
        if (String(field.label || '').toLowerCase().includes(text.slice(0, 40).toLowerCase())) host = section;
      });
    });
    if (!host) host = findOrCreateSection(schema, 'Additional Information');
    host.fields.unshift({
      key: slugKey(text.slice(0, 40), 'paragraph'),
      label: text,
      text,
      type: 'paragraph',
      required: false,
      placeholder: '',
      options: [],
      width: 'full',
      fullWidth: true,
    });
  });

  if (/please briefly describe/i.test(sourceText) && !/briefly describe|describe/i.test(haystack)) {
    const host = findOrCreateSection(schema, 'Additional Information');
    host.fields.push({
      key: 'please_briefly_describe',
      label: 'If yes, please briefly describe',
      text: '',
      type: 'textarea',
      required: false,
      placeholder: '',
      options: [],
      width: 'full',
      fullWidth: true,
    });
  }
};

const recoverMissingChecklistItems = (schema, sourceText) => {
  let columnTitles = [];
  String(sourceText || '').split('\n').forEach((line) => {
    const headingProbe = String(line || '').replace(/\t+/g, ' ').replace(/\s+/g, ' ').trim();
    if (looksLikeHeadingLine(headingProbe)) {
      columnTitles = String(line).split(/\t+/).map((item) => item.replace(/\s+/g, ' ').trim()).filter(Boolean);
      columnTitles.forEach((title) => findOrCreateSection(schema, title));
      return;
    }
    if (!columnTitles.length) return;
    const cells = String(line).split(/\t+/).map((item) => item.replace(/\s+/g, ' ').trim());
    cells.forEach((cell, idx) => {
      if (!cell || cell.length < 8 || cell.length > 90) return;
      if (isPageChrome(cell) || /:/.test(cell) || /^\d+$/.test(cell) || looksLikeHeadingLine(cell)) return;
      if (/phone:|fax:|email:|rights reserved|suite \d+/i.test(cell)) return;
      if (/^(yes|no|male|female|other)$/i.test(cell)) return;
      const section = findOrCreateSection(schema, columnTitles[Math.min(idx, columnTitles.length - 1)]);
      if (textAlreadyCaptured(schemaTextHaystack({ sections: [section] }), cell)) return;
      if (textAlreadyCaptured(schemaTextHaystack(schema), cell)) return;
      section.fields.push({
        key: slugKey(cell, `item_${section.fields.length + 1}`),
        label: cell.replace(/:$/, ''),
        text: '',
        type: /describe|other|where|specify/i.test(cell) ? 'text' : 'checkbox',
        required: false,
        placeholder: '',
        options: /describe|other|where|specify/i.test(cell) ? [] : ['Yes'],
        width: 'half',
        fullWidth: false,
      });
    });
  });
};

const enrichExtractedSchema = (schema, sourceText) => {
  const next = {
    sections: (schema.sections || []).map((section) => ({
      ...section,
      fields: Array.isArray(section.fields) ? [...section.fields] : [],
    })),
  };
  expandNumberedSeries(next, sourceText);
  injectSourceParagraphs(next, sourceText);
  recoverMissingChecklistItems(next, sourceText);
  return normalizeFormSchema(next);
};

const extractFormFromDocument = async (file) => {
  const parts = (await extractDocumentParts(file)).filter((part) => part.text && part.text.length >= 8);
  const combinedLength = parts.reduce((sum, part) => sum + part.text.length, 0);
  if (!parts.length || combinedLength < 15) {
    throw new Error('Could not extract readable text from this file. If it is a scanned PDF, please upload a text-based PDF or DOCX.');
  }

  const fileName = file.originalname || 'form';
  const extractedParts = [];
  for (let i = 0; i < parts.length; i += 1) {
    extractedParts.push(...await extractPartSmart({
      fileName,
      part: parts[i],
      index: i,
      total: parts.length,
    }));
  }

  const aiResult = mergeExtractedParts(extractedParts);
  const sourceText = parts.map((part) => part.text).join('\n');
  const normalized = enrichExtractedSchema(normalizeFormSchema(aiResult), sourceText);
  const fallbackTitle = path.basename(file.originalname || 'Custom Form', path.extname(file.originalname || ''));
  return {
    title: cleanExtractedTitle(aiResult?.title, fallbackTitle),
    short: cleanExtractedTitle(aiResult?.short || aiResult?.title, fallbackTitle).slice(0, 40),
    description: String(aiResult?.description || 'Custom assessment form').trim(),
    schema: normalized,
    sourceFile: {
      originalName: file.originalname || '',
      mimeType: file.mimetype || '',
      size: file.size || 0,
    },
  };
};

const refineFormWithAi = async ({ schema, instruction, title = '', description = '' }) => {
  const prompt = String(instruction || '').trim();
  if (!prompt) throw new Error('Please enter an instruction for AI correction');

  const current = normalizeFormSchema(schema);
  const aiResult = await callGroqJson({
    systemPrompt: `You update an existing homecare assessment form JSON schema based on the admin's instruction. Keep existing sections and fields unless the instruction asks to change, add, reorder, or remove them. Use "file" for upload/attachment fields. Keep paragraph and heading fields unless the instruction asks to change them. ${SCHEMA_GUIDE}`,
    userPrompt: `Current form:\n${JSON.stringify({ title, description, ...current }, null, 2)}\n\nAdmin instruction:\n${prompt}`,
  });

  const normalized = normalizeFormSchema(aiResult);
  return {
    title: String(aiResult?.title || title || 'Custom Form').trim(),
    short: String(aiResult?.short || aiResult?.title || title || 'Custom Form').trim().slice(0, 40),
    description: String(aiResult?.description || description || '').trim(),
    schema: normalized,
  };
};

module.exports = {
  normalizeFormSchema,
  extractFormFromDocument,
  refineFormWithAi,
};

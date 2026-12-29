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
]);

const FIELD_TYPE_ALIASES = {
  upload: 'file',
  attachment: 'file',
  document: 'file',
  file_upload: 'file',
  image: 'file',
};

const looksLikeFileField = (label, key) => /attach|upload|supporting (file|document)|scan of|copy of/i.test(`${label || ''} ${key || ''}`);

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
      let key = slugKey(f?.key || f?.label, `field_${sIdx + 1}_${fIdx + 1}`);
      let suffix = 2;
      while (usedKeys.has(key)) {
        key = `${slugKey(f?.key || f?.label, `field_${sIdx + 1}_${fIdx + 1}`)}_${suffix}`;
        suffix += 1;
      }
      usedKeys.add(key);

      const options = ['select', 'radio', 'checkbox'].includes(type)
        ? (Array.isArray(f?.options) ? f.options : [])
          .map((opt) => String(opt || '').trim())
          .filter(Boolean)
        : [];

      return {
        key,
        label: String(f?.label || `Field ${fIdx + 1}`).trim(),
        type,
        required: Boolean(f?.required),
        placeholder: String(f?.placeholder || '').trim(),
        options: ['select', 'radio', 'checkbox'].includes(type) && options.length === 0
          ? ['Yes', 'No']
          : options,
        width: (() => {
          if (type === 'textarea' || type === 'signature' || type === 'file' || f?.fullWidth || f?.width === 'full') return 'full';
          if (f?.width === 'third') return 'third';
          return 'half';
        })(),
        fullWidth: Boolean(f?.fullWidth || f?.width === 'full' || type === 'textarea' || type === 'signature' || type === 'file'),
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

const callGroqJson = async ({ systemPrompt, userPrompt }) => {
  const apiKey = String(process.env.GROQ_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('GROQ_API_KEY is not configured on the server');
  }
  const model = String(process.env.GROQ_MODEL || 'openai/gpt-oss-120b').trim();
  const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model,
      temperature: 0.2,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
    }),
  });

  if (!response.ok) {
    const errText = await response.text();
    throw new Error(errText || `Groq API error (${response.status})`);
  }

  const json = await response.json();
  const content = json?.choices?.[0]?.message?.content;
  if (!content) throw new Error('Groq returned an empty response');
  return parseJsonContent(content);
};

const extractDocumentText = async (file) => {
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
      return String(parsed?.text || '').trim();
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
    return String(result?.value || '').trim();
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
          "type": "text | textarea | number | date | select | radio | checkbox | signature | file",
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

const extractFormFromDocument = async (file) => {
  const rawText = await extractDocumentText(file);
  if (!rawText || rawText.length < 15) {
    throw new Error('Could not extract readable text from this file. If it is a scanned PDF, please upload a text-based PDF or DOCX.');
  }

  const clipped = rawText.slice(0, 18000);
  const aiResult = await callGroqJson({
    systemPrompt: `You convert homecare / healthcare assessment documents into clean, fillable web form schemas. Group related fields into logical sections. Use "signature" type for signature lines, "date" for dates, "radio" for Yes/No or single-choice items, "checkbox" for multi-select lists, "textarea" for long notes/comments, "file" when the form asks to attach, upload, or enclose a document/photo, and "text" for short inputs. ${SCHEMA_GUIDE}`,
    userPrompt: `File name: ${file.originalname || 'form'}\n\nDocument text:\n${clipped}`,
  });

  const normalized = normalizeFormSchema(aiResult);
  const fallbackTitle = path.basename(file.originalname || 'Custom Form', path.extname(file.originalname || ''));
  return {
    title: String(aiResult?.title || fallbackTitle).trim(),
    short: String(aiResult?.short || aiResult?.title || fallbackTitle).trim().slice(0, 40),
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
    systemPrompt: `You update an existing homecare assessment form JSON schema based on the admin's instruction. Keep existing sections and fields unless the instruction asks to change, add, reorder, or remove them. Use "file" for upload/attachment fields. ${SCHEMA_GUIDE}`,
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

import { GoogleGenAI } from '@google/genai';
import type {
  GapReport,
  GroundedSource,
  InterviewEvaluation,
  RoadmapReport,
} from './types.ts';

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

// Audio transcription requires v1beta (SDK 3.0+ defaults to v1).
const audioAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

function sanitizeHttpUrl(rawUrl: string | undefined): string | undefined {
  if (!rawUrl) return undefined;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function getDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

function extractGroundedSources(steps: unknown): GroundedSource[] {
  const byUrl = new Map<string, GroundedSource>();
  if (!Array.isArray(steps)) return [];

  for (const step of steps) {
    if (!step || typeof step !== 'object') continue;
    const s = step as {
      type?: string;
      content?: Array<{
        type?: string;
        annotations?: Array<{ type?: string; url?: string; title?: string }>;
      }>;
    };
    if (s.type !== 'model_output' || !Array.isArray(s.content)) continue;
    for (const block of s.content) {
      if (block.type !== 'text' || !Array.isArray(block.annotations)) continue;
      for (const ann of block.annotations) {
        if (ann.type === 'url_citation' && ann.url) {
          const safeUrl = sanitizeHttpUrl(ann.url);
          if (safeUrl && !byUrl.has(safeUrl)) {
            byUrl.set(safeUrl, {
              title: ann.title?.trim() || getDomain(safeUrl) || 'Verified Source',
              url: safeUrl,
              domain: getDomain(safeUrl),
            });
          }
        }
      }
    }
  }
  return Array.from(byUrl.values()).slice(0, 10);
}

function parseJsonObject<T>(rawText: string): T {
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '');
  const start = cleaned.indexOf('{');
  const end = cleaned.lastIndexOf('}');
  if (start === -1 || end === -1 || end <= start) {
    throw new Error('Model response did not contain a valid JSON object.');
  }
  return JSON.parse(cleaned.slice(start, end + 1)) as T;
}

async function runWithRetry<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      const msg = err instanceof Error ? err.message : String(err);
      const isTransient = msg.includes('503') || msg.includes('429') || msg.includes('UNAVAILABLE');
      if (isTransient && attempt < maxRetries) {
        await new Promise((r) => setTimeout(r, 900 * (attempt + 1)));
        continue;
      }
      throw err;
    }
  }
  throw lastError;
}

function ensureApiKey(): void {
  if (!process.env.GEMINI_API_KEY?.trim()) {
    throw new Error('GEMINI_API_KEY is not configured on the server.');
  }
}

export async function runAgent1SkillGap(params: {
  cvText: string;
  targetGoal: string;
}): Promise<GapReport> {
  ensureApiKey();

  const prompt = `
You are Agent 1 (Career & CV Skill-Gap Research Analyst) in TaleemPath AI.
First, use Google Search to verify current, authentic eligibility requirements, hiring benchmarks, and core competencies for the user's Target Goal (especially relevant for Pakistani and international candidates when scholarships or remote global roles apply).
Then carefully analyze the candidate's ACTUAL uploaded CV below against those verified real-world criteria.
CRITICAL ACCURACY RULES:
- Never fabricate degrees, projects, work history, or metrics that are not present in the CV.
- Never invent scholarship stipends, deadlines, or job requirements—only cite verified current facts from your search.
- Be honest, specific, and practical.

TARGET GOAL:
${params.targetGoal}

CANDIDATE CV TEXT:
${params.cvText.slice(0, 10000)}

After verifying requirements via Google Search, return ONLY a valid JSON object (no surrounding markdown prose) with this exact shape:
{
  "candidateSummary": "2 concise sentences summarizing the candidate's verified degree, current level, and domain strictly from their CV.",
  "matchScore": 72,
  "marketContext": "1-2 sentences summarizing verified current requirements or hiring trends for this exact goal from your research (e.g., current degree/GPA/language/stack expectations).",
  "existingStrengths": ["specific strength from CV 1", "specific strength from CV 2", "specific strength from CV 3"],
  "missingSkills": ["specific verified missing skill or requirement 1", "specific verified missing skill or requirement 2", "specific verified missing skill or requirement 3", "specific verified missing skill or requirement 4"],
  "cvWeaknesses": ["concrete CV improvement 1", "concrete CV improvement 2", "concrete CV improvement 3"],
  "actionableTip": "One high-impact, realistic next step tailored to this exact candidate and target goal."
}
`;

  const interaction = await runWithRetry(() =>
    ai.interactions.create({
      model: 'gemini-helium',
      input: prompt,
      tools: [{ type: 'google_search' }],
      generation_config: { thinking_level: 'low' },
      store: false,
    }),
  );

  const rawText = interaction.output_text || '';
  const verifiedSources = extractGroundedSources(interaction.steps);
  const parsed = parseJsonObject<Partial<GapReport>>(rawText);

  const rawScore = Number(parsed.matchScore);
  const clampedScore = Number.isFinite(rawScore) ? Math.max(10, Math.min(98, Math.round(rawScore))) : 68;

  return {
    candidateSummary: String(parsed.candidateSummary || 'Analyzed candidate profile from the uploaded CV.'),
    matchScore: clampedScore,
    marketContext: String(
      parsed.marketContext || 'Benchmarked against current verified industry and scholarship requirements.',
    ),
    existingStrengths: Array.isArray(parsed.existingStrengths)
      ? parsed.existingStrengths.map(String).slice(0, 8)
      : [],
    missingSkills: Array.isArray(parsed.missingSkills)
      ? parsed.missingSkills.map(String).slice(0, 8)
      : [],
    cvWeaknesses: Array.isArray(parsed.cvWeaknesses)
      ? parsed.cvWeaknesses.map(String).slice(0, 6)
      : [],
    actionableTip: String(
      parsed.actionableTip || 'Align your top portfolio projects directly with the verified role requirements.',
    ),
    verifiedSources,
  };
}

export async function runAgent2Roadmap(params: {
  cvText: string;
  targetGoal: string;
  gapReport: GapReport;
}): Promise<RoadmapReport> {
  ensureApiKey();

  const prompt = `
You are Agent 2 (Verified Career & Scholarship Roadmap Architect) in TaleemPath AI.
Use Google Search to discover REAL, CURRENT, official, reputable learning resources, documentation, scholarship portals, and free/high-value courses that directly close this candidate's specific skill gaps.
CRITICAL AUTHENTICITY RULES:
- Only include REAL URLs that exist from your Google Search results (official documentation, official scholarship portals like erasmus-plus.ec.europa.eu, stipendiumhungaricum.hu, daad.de, hec.gov.pk, freecodecamp.org, coursera.org, developer.mozilla.org, roadmap.sh, etc.).
- Do NOT fabricate course names, portals, URLs, or deadlines. If unsure of a deep URL, link to the official domain root returned by Google Search.
- Tailor every week directly to this student's actual baseline from Agent 1.

TARGET GOAL:
${params.targetGoal}

AGENT 1 VERIFIED SKILL-GAP REPORT:
- Candidate Summary: ${params.gapReport.candidateSummary}
- Existing Strengths: ${params.gapReport.existingStrengths.join('; ')}
- Missing Skills: ${params.gapReport.missingSkills.join('; ')}
- CV Weaknesses: ${params.gapReport.cvWeaknesses.join('; ')}
- Market Context: ${params.gapReport.marketContext}

CANDIDATE CV EXCERPT:
${params.cvText.slice(0, 3500)}

After researching verified resources via Google Search, return ONLY a valid JSON object (no markdown outside JSON) with this exact shape:
{
  "roadmapTitle": "8-Week Action Plan for ...",
  "overview": "2-sentence overview explaining why this roadmap sequence fits the student's current background.",
  "weeks": [
    {
      "period": "Weeks 1 - 2",
      "focus": "Clear milestone title",
      "tasks": ["Concrete actionable task 1", "Concrete actionable task 2", "Concrete actionable task 3"],
      "freeResource": "Verified resource or official documentation name",
      "resourceUrl": "https://verified-url-from-search",
      "deliverable": "Tangible artifact completed by end of Week 2",
      "verificationNote": "Brief note on what official source/requirement this satisfies"
    },
    {
      "period": "Weeks 3 - 4",
      "focus": "Clear milestone title",
      "tasks": ["Concrete actionable task 1", "Concrete actionable task 2", "Concrete actionable task 3"],
      "freeResource": "Verified resource name",
      "resourceUrl": "https://verified-url-from-search",
      "deliverable": "Tangible artifact completed by end of Week 4",
      "verificationNote": "Brief verification note"
    },
    {
      "period": "Weeks 5 - 6",
      "focus": "Clear milestone title",
      "tasks": ["Concrete actionable task 1", "Concrete actionable task 2", "Concrete actionable task 3"],
      "freeResource": "Verified resource name",
      "resourceUrl": "https://verified-url-from-search",
      "deliverable": "Tangible artifact completed by end of Week 6",
      "verificationNote": "Brief verification note"
    },
    {
      "period": "Weeks 7 - 8",
      "focus": "Clear milestone title",
      "tasks": ["Concrete actionable task 1", "Concrete actionable task 2", "Concrete actionable task 3"],
      "freeResource": "Verified resource name",
      "resourceUrl": "https://verified-url-from-search",
      "deliverable": "Tangible artifact completed by end of Week 8",
      "verificationNote": "Brief verification note"
    }
  ],
  "recommendedCapstoneProject": "Concrete, portfolio-worthy capstone idea bridging the student's existing skills and target goal.",
  "recommendedCertifications": [
    { "name": "Verified credential or exam (e.g. IELTS Academic / AWS Cloud Practitioner)", "provider": "Official organization", "url": "https://official-url" }
  ]
}
`;

  const interaction = await runWithRetry(() =>
    ai.interactions.create({
      model: 'gemini-helium',
      input: prompt,
      tools: [{ type: 'google_search' }],
      generation_config: { thinking_level: 'low' },
      store: false,
    }),
  );

  const rawText = interaction.output_text || '';
  const verifiedSources = extractGroundedSources(interaction.steps);
  const parsed = parseJsonObject<Partial<RoadmapReport>>(rawText);

  const weeks = Array.isArray(parsed.weeks)
    ? parsed.weeks.slice(0, 6).map((w) => ({
        period: String(w.period || 'Phase'),
        focus: String(w.focus || 'Skill Development'),
        tasks: Array.isArray(w.tasks) ? w.tasks.map(String).slice(0, 5) : [],
        freeResource: String(w.freeResource || 'Official Documentation'),
        resourceUrl: sanitizeHttpUrl(w.resourceUrl),
        deliverable: String(w.deliverable || 'Completed milestone artifact'),
        verificationNote: w.verificationNote ? String(w.verificationNote) : undefined,
      }))
    : [];

  const recommendedCertifications = Array.isArray(parsed.recommendedCertifications)
    ? parsed.recommendedCertifications.slice(0, 5).map((c) => ({
        name: String(c.name || ''),
        provider: String(c.provider || ''),
        url: sanitizeHttpUrl(c.url),
      }))
    : [];

  return {
    roadmapTitle: String(parsed.roadmapTitle || `8-Week Action Plan for ${params.targetGoal}`),
    overview: String(
      parsed.overview || 'Structured 8-week plan prioritized by your largest skill gaps and current strengths.',
    ),
    weeks,
    recommendedCapstoneProject: String(parsed.recommendedCapstoneProject || ''),
    recommendedCertifications,
    verifiedSources,
  };
}

export async function runAgent3GenerateQuestions(params: {
  cvText: string;
  targetGoal: string;
  gapReport: GapReport;
}): Promise<Array<{ question: string; category: string; focus: string }>> {
  ensureApiKey();

  const prompt = `
You are Agent 3 (Senior Technical & Scholarship Panel Interviewer) in TaleemPath AI.
Generate 5 realistic, spoken-friendly interview questions tailored specifically to this candidate's actual CV and target goal.
Reference real projects, coursework, experience, or skill gaps from their CV so the mock interview feels authentic and engaging.
Avoid robotic phrasing—write questions exactly as an experienced interviewer would speak them aloud.

TARGET GOAL: ${params.targetGoal}
CANDIDATE SUMMARY: ${params.gapReport.candidateSummary}
MISSING SKILLS: ${params.gapReport.missingSkills.join(', ')}

CANDIDATE CV:
${params.cvText.slice(0, 5000)}

Return ONLY valid JSON:
{
  "questions": [
    { "question": "...", "category": "Project Deep Dive", "focus": "Short 2-4 word focus" },
    { "question": "...", "category": "Technical Core", "focus": "Short 2-4 word focus" },
    { "question": "...", "category": "Skill Gap Probe", "focus": "Short 2-4 word focus" },
    { "question": "...", "category": "Problem Solving", "focus": "Short 2-4 word focus" },
    { "question": "...", "category": "Motivation & Fit", "focus": "Short 2-4 word focus" }
  ]
}
`;

  const interaction = await runWithRetry(() =>
    ai.interactions.create({
      model: 'gemini-helium',
      input: prompt,
      generation_config: { thinking_level: 'low' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            questions: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  question: { type: 'string' },
                  category: { type: 'string' },
                  focus: { type: 'string' },
                },
                required: ['question', 'category', 'focus'],
              },
            },
          },
          required: ['questions'],
        },
      },
      store: false,
    }),
  );

  const parsed = parseJsonObject<{ questions?: Array<{ question: string; category: string; focus: string }> }>(
    interaction.output_text || '{}',
  );
  if (!Array.isArray(parsed.questions) || parsed.questions.length === 0) {
    throw new Error('Could not generate interview questions. Please try again.');
  }
  return parsed.questions.slice(0, 5).map((q) => ({
    question: String(q.question),
    category: String(q.category || 'Interview'),
    focus: String(q.focus || 'Core Competency'),
  }));
}

export async function runAgent3EvaluateAnswer(params: {
  question: string;
  answer: string;
  targetGoal: string;
  cvText: string;
}): Promise<InterviewEvaluation> {
  ensureApiKey();

  const prompt = `
You are Agent 3 (Interview Coach & Evaluator) in TaleemPath AI.
The candidate answered the following question (possibly via live speech-to-text, so ignore minor punctuation or filler artifacts and evaluate substance, structure, clarity, technical accuracy, and relevance).

TARGET GOAL: ${params.targetGoal}
INTERVIEW QUESTION: ${params.question}
CANDIDATE ANSWER: ${params.answer}
CANDIDATE CV CONTEXT: ${params.cvText.slice(0, 2200)}

Return ONLY valid JSON:
{
  "score": 8,
  "verdict": "Strong Answer" | "Solid Foundation" | "Needs More Depth" | "Early Draft",
  "strengths": ["Specific thing done well 1", "Specific thing done well 2"],
  "improvements": ["Concrete way to improve 1", "Concrete way to improve 2"],
  "feedback": "2-3 encouraging, honest sentences explaining the score.",
  "sampleBetterAnswer": "A concise, natural, high-scoring spoken answer (STAR format) grounded strictly in this candidate's actual CV."
}
`;

  const interaction = await runWithRetry(() =>
    ai.interactions.create({
      model: 'gemini-helium',
      input: prompt,
      generation_config: { thinking_level: 'low' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: {
          type: 'object',
          properties: {
            score: { type: 'integer' },
            verdict: { type: 'string' },
            strengths: { type: 'array', items: { type: 'string' } },
            improvements: { type: 'array', items: { type: 'string' } },
            feedback: { type: 'string' },
            sampleBetterAnswer: { type: 'string' },
          },
          required: ['score', 'verdict', 'strengths', 'improvements', 'feedback', 'sampleBetterAnswer'],
        },
      },
      store: false,
    }),
  );

  const parsed = parseJsonObject<Partial<InterviewEvaluation>>(interaction.output_text || '{}');
  const num = Number(parsed.score);
  const clamped = Number.isFinite(num) ? Math.max(1, Math.min(10, Math.round(num))) : 7;

  return {
    score: clamped,
    verdict: String(parsed.verdict || (clamped >= 8 ? 'Strong Answer' : clamped >= 6 ? 'Solid Foundation' : 'Needs More Depth')),
    strengths: Array.isArray(parsed.strengths) ? parsed.strengths.map(String).slice(0, 4) : [],
    improvements: Array.isArray(parsed.improvements) ? parsed.improvements.map(String).slice(0, 4) : [],
    feedback: String(parsed.feedback || 'Good effort—add specific tools and measurable outcomes to strengthen your answer.'),
    sampleBetterAnswer: String(parsed.sampleBetterAnswer || ''),
  };
}

export async function transcribeAudioClip(base64Audio: string, mimeType: string): Promise<string> {
  ensureApiKey();
  const safeMime = mimeType.split(';')[0].trim() || 'audio/webm';
  const interaction = await runWithRetry(() =>
    audioAi.interactions.create({
      model: 'gemini-3.5-transcribe',
      input: [
        {
          type: 'audio',
          data: base64Audio,
          mime_type: safeMime,
        },
        {
          type: 'text',
          text: 'Transcribe this spoken interview answer accurately into clean English text. Return only the transcript.',
        },
      ],
      store: false,
    }),
  );
  return (interaction.output_text || '').trim();
}

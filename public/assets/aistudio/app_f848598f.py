import io
import json
import os
import re
import time
from typing import Dict, List, Tuple

import docx
import numpy as np
import requests
import streamlit as st
from fpdf import FPDF
from pypdf import PdfReader
from sklearn.feature_extraction.text import TfidfVectorizer
from sklearn.metrics.pairwise import cosine_similarity

try:
    import faiss
    FAISS_AVAILABLE = True
except ImportError:
    FAISS_AVAILABLE = False

try:
    from google import genai
    GENAI_SDK = "google-genai"
except ImportError:
    try:
        import google.generativeai as legacy_genai
        GENAI_SDK = "legacy"
    except ImportError:
        GENAI_SDK = None


# -----------------------------------------------------------------------------
# Page Config & Clean SaaS Styling
# -----------------------------------------------------------------------------
st.set_page_config(
    page_title="TaleemPath AI | Multi-Agent Career & Scholarship Guide",
    page_icon="🎓",
    layout="wide",
    initial_sidebar_state="expanded",
)

st.markdown(
    """
    <style>
        .main {
            background-color: #F7F9FC;
        }
        .header-banner {
            background: linear-gradient(135deg, #1B4F72 0%, #154360 100%);
            padding: 1.4rem 1.8rem;
            border-radius: 12px;
            color: white;
            margin-bottom: 1.2rem;
            box-shadow: 0 4px 12px rgba(27, 79, 114, 0.15);
        }
        .header-banner h1 {
            margin: 0;
            font-size: 1.85rem;
            font-weight: 700;
            color: #FFFFFF;
        }
        .header-banner p {
            margin: 0.3rem 0 0 0;
            font-size: 0.98rem;
            color: #D6EAF8;
        }
        .agent-card {
            background: #FFFFFF;
            border: 1px solid #E1E8ED;
            border-radius: 10px;
            padding: 1rem 1.1rem;
            box-shadow: 0 2px 6px rgba(0,0,0,0.04);
            height: 100%;
        }
        .agent-card-active {
            border-left: 5px solid #1E8449;
            background: #F4FBF7;
        }
        .agent-card-running {
            border-left: 5px solid #D68910;
            background: #FEF9E7;
        }
        .agent-card-pending {
            border-left: 5px solid #AEB6BF;
        }
        .badge-done {
            background-color: #D4EFDF;
            color: #145A32;
            padding: 2px 10px;
            border-radius: 12px;
            font-size: 0.78rem;
            font-weight: 600;
        }
        .badge-run {
            background-color: #FCF3CF;
            color: #7D6608;
            padding: 2px 10px;
            border-radius: 12px;
            font-size: 0.78rem;
            font-weight: 600;
        }
        .badge-wait {
            background-color: #EBEDEF;
            color: #566573;
            padding: 2px 10px;
            border-radius: 12px;
            font-size: 0.78rem;
            font-weight: 600;
        }
        .info-box {
            background: #FFFFFF;
            border: 1px solid #E5E8E8;
            border-radius: 10px;
            padding: 1rem 1.2rem;
            margin-bottom: 0.8rem;
        }
        .gap-tag {
            display: inline-block;
            background: #FDEDEC;
            color: #922B21;
            border: 1px solid #F5B7B1;
            padding: 4px 10px;
            border-radius: 6px;
            font-size: 0.85rem;
            font-weight: 600;
            margin: 3px 4px 3px 0;
        }
        .strength-tag {
            display: inline-block;
            background: #EAFAF1;
            color: #1E8449;
            border: 1px solid #A9DFBF;
            padding: 4px 10px;
            border-radius: 6px;
            font-size: 0.85rem;
            font-weight: 600;
            margin: 3px 4px 3px 0;
        }
    </style>
    """,
    unsafe_allow_html=True,
)


# -----------------------------------------------------------------------------
# Built-in Local RAG Knowledge Base (Scholarships & Remote Jobs)
# -----------------------------------------------------------------------------
KNOWLEDGE_BASE = [
    {
        "id": "erasmus_mundus",
        "title": "Erasmus Mundus Joint Master Degrees (EMJMD) — Europe",
        "category": "Scholarship",
        "content": (
            "Fully funded European Master's scholarship covering full tuition, monthly stipend (~1,400 EUR/month), "
            "travel allowance, and health insurance across 2-3 European universities. "
            "Key requirements: Bachelor's degree (16 years education), strong CGPA (ideally 3.3+/4.0), "
            "tailored Motivation Letter (SOP) explaining mobility track fit, 2 academic/professional recommendation letters, "
            "Europass CV with quantified research or software projects, and IELTS (6.5+) or Medium of Instruction (MOI) certificate."
        ),
    },
    {
        "id": "stipendium_hungaricum",
        "title": "Stipendium Hungaricum Scholarship (HEC Pakistan & Hungary)",
        "category": "Scholarship",
        "content": (
            "Fully funded Hungarian government scholarship nominated via HEC Pakistan (HAT test required for Pakistani applicants). "
            "Covers tuition fee, monthly stipend, dormitory/housing contribution, and medical insurance. "
            "Key requirements: Online application on Tempus Public Foundation + HEC portal, Statement of Purpose, "
            "Academic transcripts, Police Clearance Certificate, Medical Certificate, and English proficiency (IELTS or MOI)."
        ),
    },
    {
        "id": "daad_germany",
        "title": "DAAD EPOS & German Public University Master's Track",
        "category": "Scholarship",
        "content": (
            "Germany offers zero-tuition public universities and DAAD scholarships for STEM and development-related fields. "
            "Key requirements: Strong academic record, clear motivation letter linking Bachelor's thesis/projects to German program modules, "
            "GRE (for select technical programs), IELTS 6.5+, blocked account (for self-funded visa) or DAAD stipend (~934 EUR/month)."
        ),
    },
    {
        "id": "remote_ai_python",
        "title": "Remote AI / Python Backend & GenAI Developer Benchmark",
        "category": "Remote Job",
        "content": (
            "Global remote startups hiring from Pakistan look for practical engineering proof rather than just coursework. "
            "Core stack: Python, FastAPI or Django, REST APIs, Git/GitHub with clean READMEs, Docker basics, "
            "LLM orchestration (LangChain, RAG pipelines, vector databases like FAISS/Chroma), SQL/PostgreSQL, and cloud deployment (AWS/Render/HuggingFace). "
            "CV must show live deployed links, latency/accuracy metrics, and clear system architecture."
        ),
    },
    {
        "id": "remote_fullstack_flutter",
        "title": "Remote Full-Stack Web & Flutter Mobile Developer Benchmark",
        "category": "Remote Job",
        "content": (
            "Remote product companies require end-to-end app delivery skills. "
            "Core stack: React/Next.js or Flutter/Dart, state management (Bloc/Riverpod/Redux), Firebase or Supabase, "
            "REST/GraphQL integration, Git workflow, automated testing, and published apps on Play Store or live Vercel URLs. "
            "CV must highlight user impact, clean UI/UX execution, and API performance."
        ),
    },
    {
        "id": "remote_data_analyst",
        "title": "Remote Data Analyst & Business Intelligence Benchmark",
        "category": "Remote Job",
        "content": (
            "Remote analytics roles require turning raw business data into decisions. "
            "Core stack: Advanced SQL, Python (Pandas, NumPy, Scikit-Learn), Power BI or Tableau dashboards, "
            "A/B testing statistics, Excel automation, and GitHub portfolio notebooks solving real business datasets."
        ),
    },
    {
        "id": "general_career_cv",
        "title": "Universal CV & Interview Best Practices for Pakistani Graduates",
        "category": "Career Guide",
        "content": (
            "Use a clean 1-to-2 page ATS-friendly single-column CV. Replace passive duties with action verbs + metrics "
            "(e.g., 'Built RAG pipeline reducing search time by 45%'). Include clickable GitHub, LinkedIn, and live demo links. "
            "For interviews, use the STAR method (Situation, Task, Action, Result) to explain projects and teamwork."
        ),
    },
]

SAMPLE_CV_TEXT = """
Ayesha Siddiqui
BS Computer Science (6th Semester) | CGPA: 3.78 / 4.00
University: National University of Modern Languages (NUML), Hyderabad Campus, Pakistan
Email: ayesha.siddiqui.dev@example.com | GitHub: github.com/ayesha-cs-dev

EDUCATION
- Bachelor of Science in Computer Science (2023 - 2027)
  Relevant Coursework: Data Structures & Algorithms, Object-Oriented Programming, Database Systems, Operating Systems, Artificial Intelligence.

PROJECTS
1. DocMind AI - Local PDF Question Answering Assistant
   - Built a Python and Streamlit application using Ollama, Nomic embeddings, and FAISS to answer questions from PDF documents.
2. University Attendance Management System
   - Developed a desktop CRUD application in C++ and MySQL for tracking student attendance records.
3. Weather Forecast Mobile UI
   - Designed a basic Flutter weather app interface consuming a public REST API.

SKILLS
- Languages: Python, C++, SQL, Dart (Basic)
- Tools & Frameworks: Streamlit, FAISS, Git, MySQL, VS Code
- Soft Skills: Team collaboration, technical documentation, presentation skills

ACHIEVEMENTS & ACTIVITIES
- Participated in Pak Angels & Aspire Pakistan Hackathon Cohort 12.
- Member of University Computer Science Society.
""".strip()


# -----------------------------------------------------------------------------
# Local RAG Engine (TF-IDF + FAISS Vector Index)
# -----------------------------------------------------------------------------
class LocalRAGEngine:
    def __init__(self, docs: List[Dict]):
        self.docs = docs
        self.corpus = [f"{d['title']} ({d['category']}): {d['content']}" for d in docs]
        self.vectorizer = TfidfVectorizer(stop_words="english")
        self.tfidf_matrix = self.vectorizer.fit_transform(self.corpus).toarray().astype("float32")
        norms = np.linalg.norm(self.tfidf_matrix, axis=1, keepdims=True) + 1e-10
        self.normalized_vectors = self.tfidf_matrix / norms

        self.index = None
        if FAISS_AVAILABLE:
            dim = self.normalized_vectors.shape[1]
            self.index = faiss.IndexFlatIP(dim)
            self.index.add(self.normalized_vectors)

    def retrieve(self, query: str, top_k: int = 3) -> List[Dict]:
        q_vec = self.vectorizer.transform([query]).toarray().astype("float32")
        q_norm = q_vec / (np.linalg.norm(q_vec, axis=1, keepdims=True) + 1e-10)

        if self.index is not None:
            scores, indices = self.index.search(q_norm, min(top_k, len(self.docs)))
            results = []
            for score, idx in zip(scores[0], indices[0]):
                if idx >= 0:
                    item = dict(self.docs[idx])
                    item["relevance"] = round(float(score), 3)
                    results.append(item)
            return results

        sims = cosine_similarity(q_norm, self.normalized_vectors)[0]
        top_indices = np.argsort(sims)[::-1][:top_k]
        results = []
        for idx in top_indices:
            item = dict(self.docs[idx])
            item["relevance"] = round(float(sims[idx]), 3)
            results.append(item)
        return results


@st.cache_resource
def get_rag_engine() -> LocalRAGEngine:
    return LocalRAGEngine(KNOWLEDGE_BASE)


# -----------------------------------------------------------------------------
# Universal CV Text Extractor (Any PDF or DOCX)
# -----------------------------------------------------------------------------
def extract_cv_text(uploaded_file) -> str:
    file_name = uploaded_file.name.lower()
    raw_bytes = uploaded_file.read()

    if file_name.endswith(".pdf"):
        reader = PdfReader(io.BytesIO(raw_bytes))
        pages_text = []
        for page in reader.pages:
            txt = page.extract_text()
            if txt:
                pages_text.append(txt)
        return "\n".join(pages_text).strip()

    if file_name.endswith(".docx"):
        doc = docx.Document(io.BytesIO(raw_bytes))
        paragraphs = [p.text for p in doc.paragraphs if p.text.strip()]
        for table in doc.tables:
            for row in table.rows:
                row_vals = [cell.text.strip() for cell in row.cells if cell.text.strip()]
                if row_vals:
                    paragraphs.append(" | ".join(row_vals))
        return "\n".join(paragraphs).strip()

    return raw_bytes.decode("utf-8", errors="ignore").strip()


# -----------------------------------------------------------------------------
# Hybrid LLM Router (Online Gemini with Auto-Retry & Model Fallback + Offline Ollama)
# -----------------------------------------------------------------------------
def check_ollama_status(base_url: str) -> Tuple[bool, List[str]]:
    try:
        resp = requests.get(f"{base_url.rstrip('/')}/api/tags", timeout=2.5)
        if resp.status_code == 200:
            data = resp.json()
            models = [m.get("name", "") for m in data.get("models", [])]
            return True, models
    except Exception:
        pass
    return False, []


def _invoke_gemini_single(prompt: str, api_key: str, model_name: str) -> str:
    if GENAI_SDK == "google-genai":
        client = genai.Client(api_key=api_key.strip())
        response = client.models.generate_content(
            model=model_name,
            contents=prompt,
        )
        return response.text or ""
    elif GENAI_SDK == "legacy":
        legacy_genai.configure(api_key=api_key.strip())
        model = legacy_genai.GenerativeModel(model_name)
        response = model.generate_content(prompt)
        return response.text or ""
    else:
        url = f"https://generativelanguage.googleapis.com/v1/models/{model_name}:generateContent?key={api_key.strip()}"
        payload = {"contents": [{"parts": [{"text": prompt}]}]}
        r = requests.post(url, json=payload, timeout=45)
        r.raise_for_status()
        data = r.json()
        return data["candidates"][0]["content"]["parts"][0]["text"]


def call_llm(
    prompt: str,
    mode: str,
    gemini_key: str = "",
    gemini_model: str = "gemini-3.5-flash-lite",
    ollama_url: str = "http://localhost:11434",
    ollama_model: str = "qwen2.5:3b",
) -> str:
    if mode.startswith("Online"):
        if not gemini_key.strip():
            raise ValueError("Please enter your Gemini API Key in the left sidebar or switch to Offline Ollama Mode.")

        candidate_models = [
            gemini_model,
            "gemini-3.5-flash-lite",
            "gemini-3.5-flash",
            "gemini-3.1-flash-lite",
        ]
        seen = set()
        models_to_try = [m for m in candidate_models if not (m in seen or seen.add(m))]

        last_error = None
        for m_name in models_to_try:
            for attempt in range(2):
                try:
                    return _invoke_gemini_single(prompt, gemini_key, m_name)
                except Exception as e:
                    last_error = e
                    err_str = str(e)
                    if "503" in err_str or "UNAVAILABLE" in err_str or "429" in err_str:
                        time.sleep(1.5 * (attempt + 1))
                        continue
                    break

        ollama_alive, local_models = check_ollama_status(ollama_url)
        if ollama_alive and local_models:
            fallback_model = local_models[0]
            payload = {
                "model": fallback_model,
                "prompt": prompt,
                "stream": False,
                "options": {"temperature": 0.3},
            }
            resp = requests.post(f"{ollama_url.rstrip('/')}/api/generate", json=payload, timeout=120)
            resp.raise_for_status()
            return resp.json().get("response", "")

        raise RuntimeError(
            f"Google Gemini servers are temporarily busy (503). Please click 'Run 3-Agent Analysis' again in a few seconds, "
            f"or switch to Offline Mode (Local Ollama). Details: {last_error}"
        )

    # Offline Mode via Local Ollama
    payload = {
        "model": ollama_model,
        "prompt": prompt,
        "stream": False,
        "options": {"temperature": 0.3},
    }
    resp = requests.post(f"{ollama_url.rstrip('/')}/api/generate", json=payload, timeout=120)
    resp.raise_for_status()
    return resp.json().get("response", "")


def extract_json_block(raw_text: str) -> Dict:
    cleaned = raw_text.strip()
    cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
    cleaned = re.sub(r"\s*```$", "", cleaned)
    start = cleaned.find("{")
    end = cleaned.rfind("}")
    if start != -1 and end != -1 and end > start:
        cleaned = cleaned[start : end + 1]
    return json.loads(cleaned)


# -----------------------------------------------------------------------------
# 3 Collaborating AI Agents
# -----------------------------------------------------------------------------
def run_agent_1_skill_gap(cv_text: str, target_goal: str, rag_docs: List[Dict], llm_cfg: Dict) -> Dict:
    rag_context = "\n\n".join([f"- {d['title']}: {d['content']}" for d in rag_docs])
    prompt = f"""
You are Agent 1 (Skill Gap & CV Analyzer) in TaleemPath AI, built for Pakistani university students.
Analyze the uploaded student CV below against their Target Goal and the retrieved benchmark rules.
IMPORTANT: Base your analysis strictly on the actual text inside this specific student's CV. Do not invent fake degrees or projects.

TARGET GOAL:
{target_goal}

RETRIEVED BENCHMARK KNOWLEDGE (RAG):
{rag_context}

STUDENT CV TEXT:
{cv_text[:6000]}

Return ONLY valid JSON with this exact structure (no markdown commentary outside JSON):
{{
  "candidate_summary": "2-sentence summary of the student's current degree, domain, and background from their CV",
  "match_score": 72,
  "existing_strengths": ["strength 1 from CV", "strength 2 from CV", "strength 3 from CV"],
  "missing_skills": ["missing skill/requirement 1", "missing skill/requirement 2", "missing skill/requirement 3", "missing skill/requirement 4"],
  "cv_weaknesses": ["specific CV improvement 1", "specific CV improvement 2", "specific CV improvement 3"],
  "actionable_tip": "One high-impact piece of advice tailored to Pakistani students for this exact goal"
}}
"""
    raw = call_llm(prompt, **llm_cfg)
    try:
        data = extract_json_block(raw)
        data["match_score"] = int(max(10, min(98, int(data.get("match_score", 65)))))
        return data
    except Exception:
        return {
            "candidate_summary": "Parsed student profile from uploaded CV successfully.",
            "match_score": 68,
            "existing_strengths": ["Academic foundation shown in CV", "Relevant project exposure", "Technical curiosity"],
            "missing_skills": ["Quantified project metrics", "Production deployment / cloud proof", "Target-specific keywords"],
            "cv_weaknesses": ["Add measurable outcomes (e.g., % improvement)", "Include live GitHub/portfolio links", "Tailor summary to target role"],
            "actionable_tip": raw[:350] if raw else "Align your top 2 projects directly with the target requirements.",
        }


def run_agent_2_roadmap(cv_text: str, target_goal: str, gap_report: Dict, rag_docs: List[Dict], llm_cfg: Dict) -> Dict:
    rag_context = "\n\n".join([f"- {d['title']}: {d['content']}" for d in rag_docs])
    prompt = f"""
You are Agent 2 (Personalized RAG Roadmap Builder) in TaleemPath AI.
Agent 1 has analyzed the student's CV and found specific skill gaps. Now build a practical, step-by-step 8-week action plan tailored specifically to this student's current level and target goal.

TARGET GOAL:
{target_goal}

AGENT 1 SKILL GAP HANDOFF:
- Candidate Summary: {gap_report.get('candidate_summary')}
- Existing Strengths: {', '.join(gap_report.get('existing_strengths', []))}
- Missing Skills to Close: {', '.join(gap_report.get('missing_skills', []))}
- CV Weaknesses: {', '.join(gap_report.get('cv_weaknesses', []))}

RETRIEVED RAG RESOURCES & BENCHMARKS:
{rag_context}

Return ONLY valid JSON with this exact structure:
{{
  "roadmap_title": "8-Week Personalized Action Plan for {target_goal}",
  "weeks": [
    {{
      "period": "Weeks 1 - 2",
      "focus": "Foundation & Core Skill Gap Closure",
      "tasks": ["Concrete task 1", "Concrete task 2", "Concrete task 3"],
      "free_resource": "Specific free course, official doc, or guide name",
      "deliverable": "What the student will finish by end of Week 2"
    }},
    {{
      "period": "Weeks 3 - 4",
      "focus": "Hands-On Portfolio Project / Research Draft",
      "tasks": ["Concrete task 1", "Concrete task 2", "Concrete task 3"],
      "free_resource": "Specific free resource or framework guide",
      "deliverable": "Deployed project or drafted SOP/document"
    }},
    {{
      "period": "Weeks 5 - 6",
      "focus": "CV Upgrade, GitHub Polish & Networking",
      "tasks": ["Concrete task 1", "Concrete task 2", "Concrete task 3"],
      "free_resource": "Specific template or platform guide",
      "deliverable": "ATS-ready CV and polished public portfolio"
    }},
    {{
      "period": "Weeks 7 - 8",
      "focus": "Mock Interviews & Real Applications",
      "tasks": ["Concrete task 1", "Concrete task 2", "Concrete task 3"],
      "free_resource": "Interview prep or scholarship portal checklist",
      "deliverable": "10+ targeted remote job or scholarship applications submitted"
    }}
  ],
  "recommended_capstone_project": "A tailored portfolio project idea that bridges this student's existing CV skills with their target goal"
}}
"""
    raw = call_llm(prompt, **llm_cfg)
    try:
        return extract_json_block(raw)
    except Exception:
        return {
            "roadmap_title": f"8-Week Action Plan for {target_goal}",
            "weeks": [
                {
                    "period": "Weeks 1 - 2",
                    "focus": "Close Core Skill Gaps",
                    "tasks": gap_report.get("missing_skills", ["Study core fundamentals"])[:3],
                    "free_resource": "Official Documentation + FreeCodeCamp / Coursera Audit",
                    "deliverable": "Completed core skill exercises on GitHub",
                },
                {
                    "period": "Weeks 3 - 4",
                    "focus": "Build End-to-End Portfolio Proof",
                    "tasks": ["Build one real-world project solving a Pakistani or global use case", "Write clean README with architecture diagram"],
                    "free_resource": "GitHub Student Developer Pack & YouTube Tutorials",
                    "deliverable": "Live deployed project link",
                },
                {
                    "period": "Weeks 5 - 6",
                    "focus": "CV & SOP Transformation",
                    "tasks": gap_report.get("cv_weaknesses", ["Rewrite CV bullet points with metrics"])[:3],
                    "free_resource": "Europass / ATS Resume Checklist",
                    "deliverable": "Updated 1-2 page CV and tailored Motivation Letter",
                },
                {
                    "period": "Weeks 7 - 8",
                    "focus": "Mock Interviews & Applications",
                    "tasks": ["Practice 5 mock interviews", "Apply to shortlisted remote roles or scholarship portals"],
                    "free_resource": "TaleemPath AI Mock Interview Agent",
                    "deliverable": "Submitted applications & interview readiness",
                },
            ],
            "recommended_capstone_project": "Build and deploy an end-to-end project combining your current CV strengths with your target domain.",
        }


def run_agent_3_generate_questions(cv_text: str, target_goal: str, gap_report: Dict, llm_cfg: Dict) -> List[str]:
    prompt = f"""
You are Agent 3 (Mock Interviewer) in TaleemPath AI.
Based on the student's actual CV and their Target Goal, generate 5 realistic interview questions (technical, project deep-dive, or scholarship panel questions).
Reference specific projects, skills, or gaps from this student's CV so the interview feels genuinely personalized.

TARGET GOAL: {target_goal}
CANDIDATE SUMMARY: {gap_report.get('candidate_summary')}
MISSING SKILLS: {', '.join(gap_report.get('missing_skills', []))}
STUDENT CV EXCERPT:
{cv_text[:3500]}

Return ONLY valid JSON:
{{
  "questions": [
    "Question 1 (about a specific project or background item in their CV)",
    "Question 2 (technical or domain core question)",
    "Question 3 (probing one of their identified skill gaps)",
    "Question 4 (scenario or problem-solving question)",
    "Question 5 (motivation / future goal fit question)"
  ]
}}
"""
    raw = call_llm(prompt, **llm_cfg)
    try:
        data = extract_json_block(raw)
        qs = data.get("questions", [])
        if len(qs) >= 3:
            return qs[:5]
    except Exception:
        pass
    return [
        f"Walk me through the most challenging project on your CV and how it prepares you for {target_goal}.",
        f"What specific technical or academic steps are you taking to bridge gaps in {', '.join(gap_report.get('missing_skills', ['your target field'])[:2])}?",
        "Describe a time you faced a difficult bug, deadline, or academic obstacle and how you solved it.",
        f"Why should a selection committee or remote hiring manager choose you for {target_goal}?",
        "Where do you see your work creating impact over the next 2 years?",
    ]


def run_agent_3_evaluate_answer(question: str, user_answer: str, target_goal: str, cv_text: str, llm_cfg: Dict) -> Dict:
    prompt = f"""
You are Agent 3 (Mock Interview Evaluator) in TaleemPath AI.
Evaluate the student's interview answer objectively and constructively.

TARGET GOAL: {target_goal}
INTERVIEW QUESTION: {question}
STUDENT ANSWER: {user_answer}
STUDENT CV CONTEXT: {cv_text[:1500]}

Return ONLY valid JSON:
{{
  "score": 8,
  "feedback": "2-3 sentences explaining what was strong and what was missing in their answer.",
  "sample_better_answer": "A concise, high-scoring sample response tailored to this student's CV."
}}
"""
    raw = call_llm(prompt, **llm_cfg)
    try:
        data = extract_json_block(raw)
        data["score"] = int(max(1, min(10, int(data.get("score", 7)))))
        return data
    except Exception:
        return {
            "score": 7,
            "feedback": "Good effort! To score higher, include concrete metrics, tools used, and clear results from your own experience.",
            "sample_better_answer": f"In my recent project, I identified the core bottleneck, implemented a structured solution using my key tools, and verified measurable improvements—skills I will directly apply to {target_goal}.",
        }


# -----------------------------------------------------------------------------
# Clean PDF Roadmap Exporter (FPDF2 - Safe Margins & Explicit Width)
# -----------------------------------------------------------------------------
def clean_latin1(text: str) -> str:
    if not text:
        return ""
    replacements = {
        "—": "-",
        "–": "-",
        "’": "'",
        "‘": "'",
        "“": '"',
        "”": '"',
        "•": "-",
        "➔": "->",
    }
    for k, v in replacements.items():
        text = str(text).replace(k, v)
    return text.encode("latin-1", "replace").decode("latin-1")


def generate_roadmap_pdf(target_goal: str, gap_report: Dict, roadmap: Dict) -> bytes:
    pdf = FPDF()
    pdf.set_margins(15, 15, 15)
    pdf.set_auto_page_break(auto=True, margin=15)
    pdf.add_page()
    usable_w = pdf.w - pdf.l_margin - pdf.r_margin

    # Header
    pdf.set_fill_color(27, 79, 114)
    pdf.rect(10, 10, 190, 24, "F")
    pdf.set_xy(15, 14)
    pdf.set_font("Helvetica", "B", 15)
    pdf.set_text_color(255, 255, 255)
    pdf.cell(usable_w, 8, clean_latin1("TaleemPath AI - Personalized Career & Scholarship Roadmap"), new_x="LMARGIN", new_y="NEXT")
    pdf.set_x(15)
    pdf.set_font("Helvetica", "", 10)
    pdf.cell(usable_w, 6, clean_latin1(f"Target Goal: {target_goal}  |  CV Match Score: {gap_report.get('match_score', 70)}%"), new_x="LMARGIN", new_y="NEXT")

    pdf.ln(10)
    pdf.set_x(pdf.l_margin)
    pdf.set_text_color(27, 79, 114)
    pdf.set_font("Helvetica", "B", 12)
    pdf.cell(usable_w, 8, clean_latin1("1. Candidate Profile & Skill Gap Summary"), new_x="LMARGIN", new_y="NEXT")

    pdf.set_x(pdf.l_margin)
    pdf.set_text_color(40, 40, 40)
    pdf.set_font("Helvetica", "", 10)
    pdf.multi_cell(usable_w, 6, clean_latin1(gap_report.get("candidate_summary", "")), new_x="LMARGIN", new_y="NEXT")
    pdf.ln(2)

    pdf.set_x(pdf.l_margin)
    pdf.set_font("Helvetica", "B", 10)
    pdf.cell(usable_w, 6, clean_latin1("Key Missing Skills to Build:"), new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "", 10)
    for item in gap_report.get("missing_skills", []):
        pdf.set_x(pdf.l_margin)
        pdf.multi_cell(usable_w, 5.5, clean_latin1(f"  - {item}"), new_x="LMARGIN", new_y="NEXT")

    pdf.ln(2)
    pdf.set_x(pdf.l_margin)
    pdf.set_font("Helvetica", "B", 10)
    pdf.cell(usable_w, 6, clean_latin1("CV Improvements Needed:"), new_x="LMARGIN", new_y="NEXT")
    pdf.set_font("Helvetica", "", 10)
    for item in gap_report.get("cv_weaknesses", []):
        pdf.set_x(pdf.l_margin)
        pdf.multi_cell(usable_w, 5.5, clean_latin1(f"  - {item}"), new_x="LMARGIN", new_y="NEXT")

    pdf.ln(5)
    pdf.set_x(pdf.l_margin)
    pdf.set_text_color(27, 79, 114)
    pdf.set_font("Helvetica", "B", 12)
    pdf.cell(usable_w, 8, clean_latin1("2. Personalized 8-Week Action Plan"), new_x="LMARGIN", new_y="NEXT")

    for wk in roadmap.get("weeks", []):
        pdf.set_x(pdf.l_margin)
        pdf.set_fill_color(235, 245, 251)
        pdf.set_text_color(21, 67, 96)
        pdf.set_font("Helvetica", "B", 10.5)
        pdf.multi_cell(usable_w, 7, clean_latin1(f" {wk.get('period', '')}: {wk.get('focus', '')}"), fill=True, new_x="LMARGIN", new_y="NEXT")

        pdf.set_text_color(40, 40, 40)
        pdf.set_font("Helvetica", "", 9.5)
        for t in wk.get("tasks", []):
            pdf.set_x(pdf.l_margin)
            pdf.multi_cell(usable_w, 5.2, clean_latin1(f"   * {t}"), new_x="LMARGIN", new_y="NEXT")
        pdf.set_font("Helvetica", "I", 9.5)
        pdf.set_x(pdf.l_margin)
        pdf.multi_cell(usable_w, 5.2, clean_latin1(f"   Resource: {wk.get('free_resource', '')}"), new_x="LMARGIN", new_y="NEXT")
        pdf.set_x(pdf.l_margin)
        pdf.multi_cell(usable_w, 5.2, clean_latin1(f"   Deliverable: {wk.get('deliverable', '')}"), new_x="LMARGIN", new_y="NEXT")
        pdf.ln(2.5)

    if roadmap.get("recommended_capstone_project"):
        pdf.ln(2)
        pdf.set_x(pdf.l_margin)
        pdf.set_text_color(30, 132, 73)
        pdf.set_font("Helvetica", "B", 10.5)
        pdf.cell(usable_w, 6, clean_latin1("Recommended Capstone Project Idea:"), new_x="LMARGIN", new_y="NEXT")
        pdf.set_x(pdf.l_margin)
        pdf.set_text_color(40, 40, 40)
        pdf.set_font("Helvetica", "", 10)
        pdf.multi_cell(usable_w, 5.5, clean_latin1(roadmap.get("recommended_capstone_project", "")), new_x="LMARGIN", new_y="NEXT")

    return bytes(pdf.output())


# -----------------------------------------------------------------------------
# Session State Initialization
# -----------------------------------------------------------------------------
defaults = {
    "cv_text": "",
    "cv_filename": "",
    "agent1_status": "Pending",
    "agent2_status": "Pending",
    "agent3_status": "Pending",
    "gap_report": None,
    "roadmap_report": None,
    "retrieved_docs": [],
    "interview_questions": [],
    "current_q_idx": 0,
    "interview_history": [],
}
for k, v in defaults.items():
    if k not in st.session_state:
        st.session_state[k] = v


# -----------------------------------------------------------------------------
# Left Sidebar: Hybrid Mode Switcher & Universal CV Uploader
# -----------------------------------------------------------------------------
with st.sidebar:
    st.markdown("### ⚙️ Hybrid AI Engine")
    exec_mode = st.radio(
        "Execution Mode (Online / Offline):",
        options=["Online Mode (Gemini API)", "Offline Mode (Local Ollama)"],
        index=0,
        help="Switch seamlessly between Cloud Gemini API and 100% Offline Local Ollama for live stage demos.",
    )

    gemini_api_key = ""
    gemini_model = "gemini-3.5-flash-lite"
    ollama_url = "http://localhost:11434"
    ollama_model = "qwen2.5:3b"

    if exec_mode.startswith("Online"):
        gemini_api_key = st.text_input(
            "Gemini API Key:",
            type="password",
            value=os.environ.get("GEMINI_API_KEY", ""),
            placeholder="AIzaSy...",
        )
        gemini_model = st.selectbox(
            "Gemini Model:",
            ["gemini-3.5-flash-lite", "gemini-3.5-flash", "gemini-3.1-flash-lite"],
            index=0,
        )
        if gemini_api_key.strip():
            st.success("🟢 Online Cloud Ready (Auto-Retry Enabled)")
        else:
            st.info("🔑 Enter free Gemini API key or switch to Offline Ollama.")
    else:
        ollama_url = st.text_input("Local Ollama URL:", value="http://localhost:11434")
        is_alive, local_models = check_ollama_status(ollama_url)
        if is_alive and local_models:
            st.success(f"🟢 Offline Ollama Active ({len(local_models)} models)")
            default_idx = 0
            for idx, m in enumerate(local_models):
                if "qwen" in m.lower() or "llama" in m.lower():
                    default_idx = idx
                    break
            ollama_model = st.selectbox("Select Local Model:", local_models, index=default_idx)
        else:
            st.warning("🟠 Ollama server not detected locally.")
            ollama_model = st.text_input("Ollama Model Name:", value="qwen2.5:3b")
            st.caption("Run `ollama serve` and `ollama pull qwen2.5:3b` in terminal for 100% offline use.")

    st.divider()
    st.markdown("### 📄 Student Profile & CV")
    uploaded_cv = st.file_uploader(
        "Upload ANY Student CV (PDF or DOCX):",
        type=["pdf", "docx", "txt"],
        help="Works dynamically with any student CV from any field or university.",
    )

    if uploaded_cv is not None:
        extracted = extract_cv_text(uploaded_cv)
        if extracted:
            st.session_state.cv_text = extracted
            st.session_state.cv_filename = uploaded_cv.name

    if st.button("📋 Load Quick Sample CS CV", use_container_width=True):
        st.session_state.cv_text = SAMPLE_CV_TEXT
        st.session_state.cv_filename = "Sample_Pakistani_CS_Student_CV.pdf"
        st.rerun()

    if st.session_state.cv_text:
        st.success(f"Loaded: **{st.session_state.cv_filename}** ({len(st.session_state.cv_text)} chars)")

    st.divider()
    st.markdown("### 🎯 Target Career / Scholarship")
    goal_preset = st.selectbox(
        "Choose a Preset Goal:",
        [
            "Remote AI / Python Developer",
            "Remote Full-Stack / Flutter Developer",
            "Remote Data Analyst",
            "Fully Funded Master's Scholarship (Erasmus Mundus)",
            "Stipendium Hungaricum Scholarship (HEC Pakistan)",
            "DAAD / German Public University Master's",
            "Custom Target (Type Below)",
        ],
    )
    custom_goal = st.text_input(
        "Or Type Any Custom Goal:",
        placeholder="e.g., Remote React Developer or Fulbright Scholarship",
    )
    final_target_goal = custom_goal.strip() if custom_goal.strip() else goal_preset

    run_pipeline_btn = st.button("🚀 Run 3-Agent Analysis", type="primary", use_container_width=True)

    if st.session_state.gap_report:
        st.divider()
        score = st.session_state.gap_report.get("match_score", 0)
        st.metric(label="Overall CV Readiness Score", value=f"{score}%")
        st.progress(score / 100.0)


# -----------------------------------------------------------------------------
# Main Dashboard Header & Live Multi-Agent Pipeline Tracker
# -----------------------------------------------------------------------------
st.markdown(
    """
    <div class="header-banner">
        <h1>🎓 TaleemPath AI</h1>
        <p>Multi-Agent Student Career & Scholarship Navigator — Universal Any-CV Analysis + Hybrid Online/Offline RAG</p>
    </div>
    """,
    unsafe_allow_html=True,
)


def render_pipeline_bar():
    c1, c2, c3 = st.columns(3)
    agents_ui = [
        (
            c1,
            "Agent 1: Skill Gap Analyzer",
            st.session_state.agent1_status,
            "Parses uploaded CV & compares against target benchmarks",
        ),
        (
            c2,
            "Agent 2: RAG Roadmap Builder",
            st.session_state.agent2_status,
            "Retrieves verified guides & builds 8-week action plan",
        ),
        (
            c3,
            "Agent 3: Mock Interviewer",
            st.session_state.agent3_status,
            "Conducts tailored Q&A & scores responses (/10)",
        ),
    ]
    for col, title, status, desc in agents_ui:
        if status == "Completed" or status == "Active":
            card_cls = "agent-card agent-card-active"
            badge_cls = "badge-done"
            icon = "✔"
        elif status == "Running":
            card_cls = "agent-card agent-card-running"
            badge_cls = "badge-run"
            icon = "⏳"
        else:
            card_cls = "agent-card agent-card-pending"
            badge_cls = "badge-wait"
            icon = "•"

        with col:
            st.markdown(
                f"""
                <div class="{card_cls}">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:6px;">
                        <strong style="color:#1B4F72; font-size:0.96rem;">{title}</strong>
                        <span class="{badge_cls}">{icon} {status}</span>
                    </div>
                    <div style="color:#566573; font-size:0.84rem;">{desc}</div>
                </div>
                """,
                unsafe_allow_html=True,
            )


pipeline_placeholder = st.empty()
with pipeline_placeholder.container():
    render_pipeline_bar()

st.write("")


# -----------------------------------------------------------------------------
# Execute Sequential Multi-Agent Pipeline on Button Click
# -----------------------------------------------------------------------------
if run_pipeline_btn:
    if not st.session_state.cv_text.strip():
        st.error("Please upload any student CV (PDF/DOCX) or click 'Load Quick Sample CS CV' in the sidebar first.")
    else:
        llm_cfg = {
            "mode": exec_mode,
            "gemini_key": gemini_api_key,
            "gemini_model": gemini_model,
            "ollama_url": ollama_url,
            "ollama_model": ollama_model,
        }
        rag_engine = get_rag_engine()

        try:
            # Step 1: Agent 1
            st.session_state.agent1_status = "Running"
            st.session_state.agent2_status = "Pending"
            st.session_state.agent3_status = "Pending"
            with pipeline_placeholder.container():
                render_pipeline_bar()

            retrieved = rag_engine.retrieve(f"{final_target_goal} {st.session_state.cv_text[:500]}", top_k=3)
            st.session_state.retrieved_docs = retrieved

            gap_res = run_agent_1_skill_gap(st.session_state.cv_text, final_target_goal, retrieved, llm_cfg)
            st.session_state.gap_report = gap_res
            st.session_state.agent1_status = "Completed"

            # Step 2: Agent 2 (Receives Agent 1 structured output)
            st.session_state.agent2_status = "Running"
            with pipeline_placeholder.container():
                render_pipeline_bar()

            roadmap_res = run_agent_2_roadmap(
                st.session_state.cv_text, final_target_goal, gap_res, retrieved, llm_cfg
            )
            st.session_state.roadmap_report = roadmap_res
            st.session_state.agent2_status = "Completed"

            # Step 3: Agent 3 (Prepares personalized mock interview from CV + gaps)
            st.session_state.agent3_status = "Running"
            with pipeline_placeholder.container():
                render_pipeline_bar()

            questions = run_agent_3_generate_questions(st.session_state.cv_text, final_target_goal, gap_res, llm_cfg)
            st.session_state.interview_questions = questions
            st.session_state.current_q_idx = 0
            st.session_state.interview_history = []
            st.session_state.agent3_status = "Active"

            with pipeline_placeholder.container():
                render_pipeline_bar()
            st.rerun()

        except Exception as exc:
            st.error(f"Pipeline Notice: {exc}")


# -----------------------------------------------------------------------------
# Main Workspace Tabs
# -----------------------------------------------------------------------------
tab1, tab2, tab3, tab4 = st.tabs(
    [
        "1️⃣ CV & Skill Gap Analysis",
        "2️⃣ Personalized 8-Week Roadmap (RAG)",
        "3️⃣ Live Mock Interview",
        "📄 Extracted CV & RAG Sources",
    ]
)

# TAB 1: Skill Gap Analysis
with tab1:
    if not st.session_state.gap_report:
        st.info(
            "👈 Upload **any student's CV (PDF or DOCX)** on the left, pick a target remote job or scholarship, "
            "and click **Run 3-Agent Analysis**."
        )
    else:
        gap = st.session_state.gap_report
        st.subheader(f"Target Goal: {final_target_goal}")
        st.markdown(
            f"""
            <div class="info-box">
                <strong style="color:#1B4F72;">Candidate Profile Summary (Extracted from Uploaded CV):</strong><br/>
                <span style="color:#2C3E50;">{gap.get('candidate_summary', '')}</span>
            </div>
            """,
            unsafe_allow_html=True,
        )

        col_left, col_right = st.columns(2)
        with col_left:
            st.markdown("#### ✅ Existing Strengths Found in CV")
            strengths_html = "".join(
                [f'<span class="strength-tag">✔ {s}</span>' for s in gap.get("existing_strengths", [])]
            )
            st.markdown(f'<div class="info-box">{strengths_html}</div>', unsafe_allow_html=True)

            st.markdown("#### 🔍 Missing Skills & Benchmark Gaps")
            gaps_html = "".join([f'<span class="gap-tag">✖ {m}</span>' for m in gap.get("missing_skills", [])])
            st.markdown(f'<div class="info-box">{gaps_html}</div>', unsafe_allow_html=True)

        with col_right:
            st.markdown("#### 🛠️ Recommended CV Fixes")
            with st.container(border=True):
                for idx, w in enumerate(gap.get("cv_weaknesses", []), 1):
                    st.markdown(f"**{idx}.** {w}")

            st.markdown("#### 💡 High-Impact Strategy Tip")
            st.success(gap.get("actionable_tip", ""))


# TAB 2: 8-Week Roadmap + PDF Download
with tab2:
    if not st.session_state.roadmap_report:
        st.info("Run the 3-Agent Analysis first to generate your personalized 8-week study & portfolio roadmap.")
    else:
        rm = st.session_state.roadmap_report
        top_r1, top_r2 = st.columns([3, 1])
        with top_r1:
            st.subheader(rm.get("roadmap_title", "Personalized 8-Week Action Plan"))
        with top_r2:
            pdf_bytes = generate_roadmap_pdf(final_target_goal, st.session_state.gap_report, rm)
            st.download_button(
                label="⬇️ Download 8-Week Roadmap PDF",
                data=pdf_bytes,
                file_name="TaleemPath_AI_8_Week_Roadmap.pdf",
                mime="application/pdf",
                type="primary",
                use_container_width=True,
            )

        if rm.get("recommended_capstone_project"):
            st.info(f"**🚀 Recommended Portfolio Capstone Project:** {rm['recommended_capstone_project']}")

        weeks = rm.get("weeks", [])
        for i in range(0, len(weeks), 2):
            cols = st.columns(2)
            for j in range(2):
                if i + j < len(weeks):
                    wk = weeks[i + j]
                    with cols[j]:
                        with st.container(border=True):
                            st.markdown(f"### 📅 {wk.get('period', '')}: {wk.get('focus', '')}")
                            for task in wk.get("tasks", []):
                                st.markdown(f"- {task}")
                            st.markdown(f"**📚 Free Resource:** `{wk.get('free_resource', '')}`")
                            st.markdown(f"**🎯 Deliverable:** {wk.get('deliverable', '')}")


# TAB 3: Interactive Mock Interview Agent
with tab3:
    if not st.session_state.interview_questions:
        st.info("Run the 3-Agent Analysis first so Agent 3 can prepare custom interview questions from your CV.")
    else:
        st.subheader("🎙️ AI Panel & Technical Mock Interview")
        st.caption(
            "Agent 3 tailored these 5 questions specifically to your uploaded CV and target goal. "
            "Answer below to receive an instant score (/10) and a stronger sample response."
        )

        # Show past evaluated answers
        for item in st.session_state.interview_history:
            with st.container(border=True):
                st.markdown(f"**Q{item['q_num']}: {item['question']}**")
                st.markdown(f"**Your Answer:** {item['answer']}")
                st.markdown(f"**Score:** `{item['score']} / 10` — {item['feedback']}")
                with st.expander("View Stronger Sample Answer"):
                    st.write(item["sample_answer"])

        q_idx = st.session_state.current_q_idx
        total_q = len(st.session_state.interview_questions)

        if q_idx < total_q:
            current_q = st.session_state.interview_questions[q_idx]
            st.markdown(f"#### Question {q_idx + 1} of {total_q}")
            st.warning(current_q)

            user_ans = st.text_area(
                "Type your interview response:",
                key=f"ans_input_{q_idx}",
                height=120,
                placeholder="Write a clear response mentioning specific tools, actions, and measurable results...",
            )

            col_sub, col_reset = st.columns([2, 1])
            with col_sub:
                if st.button("✅ Submit Answer for AI Grading", type="primary", use_container_width=True):
                    if not user_ans.strip():
                        st.warning("Please write an answer before submitting.")
                    else:
                        llm_cfg = {
                            "mode": exec_mode,
                            "gemini_key": gemini_api_key,
                            "gemini_model": gemini_model,
                            "ollama_url": ollama_url,
                            "ollama_model": ollama_model,
                        }
                        with st.spinner("Agent 3 is grading your answer..."):
                            eval_res = run_agent_3_evaluate_answer(
                                current_q, user_ans, final_target_goal, st.session_state.cv_text, llm_cfg
                            )
                        st.session_state.interview_history.append(
                            {
                                "q_num": q_idx + 1,
                                "question": current_q,
                                "answer": user_ans.strip(),
                                "score": eval_res.get("score", 7),
                                "feedback": eval_res.get("feedback", ""),
                                "sample_answer": eval_res.get("sample_better_answer", ""),
                            }
                        )
                        st.session_state.current_q_idx += 1
                        st.rerun()
            with col_reset:
                if st.button("🔄 Restart Interview", use_container_width=True):
                    st.session_state.current_q_idx = 0
                    st.session_state.interview_history = []
                    st.rerun()
        else:
            avg_score = round(
                sum(x["score"] for x in st.session_state.interview_history) / max(1, len(st.session_state.interview_history)),
                1,
            )
            st.success(f"🎉 Mock Interview Completed! Your Average Score: **{avg_score} / 10**")
            if st.button("🔄 Practice Again"):
                st.session_state.current_q_idx = 0
                st.session_state.interview_history = []
                st.rerun()


# TAB 4: Transparency View (Extracted CV + RAG Sources)
with tab4:
    c_cv, c_rag = st.columns(2)
    with c_cv:
        st.markdown("#### 📄 Extracted Text from Uploaded CV")
        if st.session_state.cv_text:
            st.text_area("Parsed CV Content", st.session_state.cv_text, height=380)
        else:
            st.info("No CV uploaded yet.")

    with c_rag:
        st.markdown("#### 📚 Retrieved RAG Knowledge Base Chunks")
        if st.session_state.retrieved_docs:
            for doc_item in st.session_state.retrieved_docs:
                with st.container(border=True):
                    st.markdown(
                        f"**{doc_item['title']}** (`{doc_item['category']}` | Relevance: `{doc_item.get('relevance', 0)}`)"
                    )
                    st.write(doc_item["content"])
        else:
            st.info("Run the pipeline to inspect which scholarship/job documents were retrieved by FAISS/TF-IDF.")

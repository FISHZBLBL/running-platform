import type {
  AiDeepAnalysis,
  AiPredictionAnalysis,
  DeepseekKeyStatus,
  PredictionResult,
  PredictionTargetConfig,
  PublicUser,
  RunnerProfile,
  RunningRecord,
  RunningShoe,
  WeightRecord
} from "@shared/types";
import { buildPrediction } from "@shared/predictions";
import { validatePredictionTargetPatch, validateRunPayload, validateRunnerProfilePayload, validateWeightPayload } from "@shared/validation";

type LocalUser = PublicUser & {
  password: string;
};

type LocalState = {
  sessionUsername: string | null;
  loggedOut?: boolean;
  localSeedVersion: string | null;
  users: LocalUser[];
  runsByUser: Record<string, RunningRecord[]>;
  shoesByUser: Record<string, RunningShoe[]>;
  weightsByUser: Record<string, WeightRecord[]>;
  runnerProfilesByUser: Record<string, RunnerProfile | null>;
};

const LOCAL_STATE_KEY = "running-platform-local-preview";
const LOCAL_PREVIEW_USERNAME = "local-preview";

function isLocalPreviewHost() {
  const host = window.location.hostname;
  if (window.location.port === "8888") return false;
  if (typeof window.location.search === "string" && new URLSearchParams(window.location.search).get("api") === "live") {
    return false;
  }
  const env = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
  if (env?.VITE_USE_LIVE_API === "true") return false;
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host.startsWith("192.168.") ||
    host.startsWith("10.") ||
    /^172\.(1[6-9]|2\d|3[0-1])\./.test(host)
  );
}

function readLocalState(): LocalState {
  const fallback: LocalState = {
    sessionUsername: null,
    loggedOut: false,
    localSeedVersion: null,
    users: [],
    runsByUser: {},
    shoesByUser: {},
    weightsByUser: {},
    runnerProfilesByUser: {}
  };
  try {
    const parsed = JSON.parse(localStorage.getItem(LOCAL_STATE_KEY) ?? "{}") as Partial<LocalState>;
    return {
      sessionUsername: typeof parsed.sessionUsername === "string" ? parsed.sessionUsername : null,
      loggedOut: parsed.loggedOut === true,
      localSeedVersion: typeof parsed.localSeedVersion === "string" ? parsed.localSeedVersion : null,
      users: Array.isArray(parsed.users) ? parsed.users : [],
      runsByUser: parsed.runsByUser && typeof parsed.runsByUser === "object" ? parsed.runsByUser : {},
      shoesByUser: parsed.shoesByUser && typeof parsed.shoesByUser === "object" ? parsed.shoesByUser : {},
      weightsByUser: parsed.weightsByUser && typeof parsed.weightsByUser === "object" ? parsed.weightsByUser : {},
      runnerProfilesByUser:
        parsed.runnerProfilesByUser && typeof parsed.runnerProfilesByUser === "object" ? parsed.runnerProfilesByUser : {}
    };
  } catch {
    return fallback;
  }
}

function writeLocalState(state: LocalState) {
  try {
    localStorage.setItem(LOCAL_STATE_KEY, JSON.stringify(state));
  } catch (error) {
    if (error instanceof DOMException && (error.name === "QuotaExceededError" || error.name === "NS_ERROR_DOM_QUOTA_REACHED")) {
      throw new Error("本地预览存储空间不足。请换一张更小的图片，或先删除部分本地预览数据。");
    }
    throw error;
  }
}

function localUser(state: LocalState): PublicUser | null {
  return state.sessionUsername ? { username: state.sessionUsername } : null;
}

function ensureLocalPreviewSession(state: LocalState): PublicUser {
  if (!state.users.some((user) => user.username === LOCAL_PREVIEW_USERNAME)) {
    state.users.push({ username: LOCAL_PREVIEW_USERNAME, password: "local-preview" });
  }
  state.sessionUsername = LOCAL_PREVIEW_USERNAME;
  state.runsByUser[LOCAL_PREVIEW_USERNAME] ??= [];
  state.shoesByUser[LOCAL_PREVIEW_USERNAME] ??= [];
  state.weightsByUser[LOCAL_PREVIEW_USERNAME] ??= [];
  state.runnerProfilesByUser[LOCAL_PREVIEW_USERNAME] ??= null;
  writeLocalState(state);
  return { username: LOCAL_PREVIEW_USERNAME };
}

async function readLocalPreviewSeed<T>(path: string): Promise<T[]> {
  const response = await fetch(path, { cache: "no-store" });
  if (response.status === 404) return [];
  if (!response.ok) throw new Error(`本地预览种子读取失败：${path}`);
  const value = await response.json();
  return Array.isArray(value) ? value as T[] : [];
}

async function hydrateLocalPreviewSeed(state: LocalState): Promise<void> {
  try {
    const [runs, shoes, weights] = await Promise.all([
      readLocalPreviewSeed<RunningRecord>("/local-preview-runs.json"),
      readLocalPreviewSeed<RunningShoe>("/local-preview-shoes.json"),
      readLocalPreviewSeed<WeightRecord>("/local-preview-weights.json")
    ]);
    if (runs.length === 0 && shoes.length === 0 && weights.length === 0) return;
    const latestUpdate = [...runs, ...shoes, ...weights].reduce(
      (latest, record) => "updatedAt" in record && typeof record.updatedAt === "string" && record.updatedAt > latest ? record.updatedAt : latest,
      ""
    );
    const version = `${runs.length}:${shoes.length}:${weights.length}:${latestUpdate}`;
    if (state.localSeedVersion === version) return;
    state.runsByUser[LOCAL_PREVIEW_USERNAME] = runs;
    state.shoesByUser[LOCAL_PREVIEW_USERNAME] = shoes;
    state.weightsByUser[LOCAL_PREVIEW_USERNAME] = weights;
    state.localSeedVersion = version;
    writeLocalState(state);
  } catch {
    // Keep local preview usable when optional seed files are absent or malformed.
  }
}

function requireLocalUsername(state: LocalState): string {
  if (!state.sessionUsername) {
    throw new Error("请先登录本地预览账户。");
  }
  return state.sessionUsername;
}

async function localPreviewRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const url = new URL(path, window.location.origin);
  const method = (init.method ?? "GET").toUpperCase();
  const state = readLocalState();
  const jsonBody = typeof init.body === "string" ? JSON.parse(init.body) : {};

  if (url.pathname === "/api/me") {
    if (state.loggedOut) {
      return { user: null } as T;
    }
    const user = state.sessionUsername ? { username: state.sessionUsername } : ensureLocalPreviewSession(state);
    await hydrateLocalPreviewSeed(state);
    return { user } as T;
  }
  if (url.pathname === "/api/auth/logout") {
    state.sessionUsername = null;
    state.loggedOut = true;
    writeLocalState(state);
    return { ok: true } as T;
  }
  if (url.pathname === "/api/auth/register" && method === "POST") {
    const username = String(jsonBody.username ?? "").trim().toLowerCase();
    const password = String(jsonBody.password ?? "");
    const inviteCode = String(jsonBody.inviteCode ?? "");
    if (!username || !password) throw new Error("请输入用户名和密码。");
    if (inviteCode !== "local-preview-only") throw new Error("本地预览邀请码不正确。");
    if (password.length < 6) throw new Error("密码至少需要 6 位。");
    if (state.users.some((user) => user.username === username)) throw new Error("该用户名已存在，请直接登录或更换用户名。");
    state.users.push({ username, password });
    state.sessionUsername = username;
    state.loggedOut = false;
    state.runsByUser[username] ??= [];
    state.shoesByUser[username] ??= [];
    state.weightsByUser[username] ??= [];
    state.runnerProfilesByUser[username] ??= null;
    writeLocalState(state);
    return { user: { username } } as T;
  }
  if (url.pathname === "/api/auth/login" && method === "POST") {
    const username = String(jsonBody.username ?? "").trim().toLowerCase();
    const password = String(jsonBody.password ?? "");
    const user = state.users.find((item) => item.username === username && item.password === password);
    if (!user) throw new Error("本地预览账户不存在或密码不正确。");
    state.sessionUsername = username;
    state.loggedOut = false;
    writeLocalState(state);
    return { user: { username } } as T;
  }

  const username = requireLocalUsername(state);
  state.runsByUser[username] ??= [];
  state.shoesByUser[username] ??= [];
  state.weightsByUser[username] ??= [];
  state.runnerProfilesByUser[username] ??= null;

  if (url.pathname === "/api/runner-profile" && method === "GET") {
    return { profile: state.runnerProfilesByUser[username] } as T;
  }
  if (url.pathname === "/api/runner-profile" && method === "PATCH") {
    const existing = state.runnerProfilesByUser[username];
    const profile = validatePredictionTargetPatch(jsonBody, existing ?? undefined);
    state.runnerProfilesByUser[username] = profile;
    writeLocalState(state);
    return { profile } as T;
  }
  if (url.pathname === "/api/ai-settings/deepseek" && method === "GET") {
    return { deepseek: { configured: false, maskedKey: null, updatedAt: null, customPrompt: "" } } as T;
  }
  if (url.pathname === "/api/ai-settings/deepseek" || url.pathname === "/api/ai-prediction") {
    throw new Error("DeepSeek 智能服务需要通过 npm run netlify:dev 启动，纯 Vite 预览不会保存 API Key。");
  }
  if (url.pathname === "/api/runner-profile" && method === "PUT") {
    const existing = state.runnerProfilesByUser[username];
    const profile = validateRunnerProfilePayload(jsonBody, existing ?? undefined);
    state.runnerProfilesByUser[username] = profile;
    writeLocalState(state);
    return { profile } as T;
  }

  if (url.pathname === "/api/runs" && method === "GET") {
    return { runs: [...state.runsByUser[username]].sort((a, b) => new Date(b.dateTime).getTime() - new Date(a.dateTime).getTime()) } as T;
  }
  if (url.pathname === "/api/runs" && method === "POST") {
    const run = validateRunPayload(jsonBody);
    state.runsByUser[username] = [run, ...state.runsByUser[username].filter((item) => item.id !== run.id)];
    writeLocalState(state);
    return { run } as T;
  }
  if (url.pathname.startsWith("/api/runs/") && method === "PUT") {
    const runId = decodeURIComponent(url.pathname.replace("/api/runs/", ""));
    const existing = state.runsByUser[username].find((item) => item.id === runId);
    const run = validateRunPayload({ ...jsonBody, id: runId }, existing);
    state.runsByUser[username] = [run, ...state.runsByUser[username].filter((item) => item.id !== run.id)];
    writeLocalState(state);
    return { run } as T;
  }
  if (url.pathname.startsWith("/api/runs/") && method === "DELETE") {
    const runId = decodeURIComponent(url.pathname.replace("/api/runs/", ""));
    state.runsByUser[username] = state.runsByUser[username].filter((item) => item.id !== runId);
    writeLocalState(state);
    return { ok: true } as T;
  }
  if (url.pathname === "/api/shoes" && method === "GET") {
    return { shoes: [...state.shoesByUser[username]].sort((a, b) => a.name.localeCompare(b.name)) } as T;
  }
  if (url.pathname === "/api/shoes" && method === "POST") {
    const now = new Date().toISOString();
    const shoe: RunningShoe = {
      id: String(jsonBody.id),
      name: String(jsonBody.name ?? "").trim(),
      photoKey: typeof jsonBody.photoKey === "string" ? jsonBody.photoKey : null,
      photoUrl: typeof jsonBody.photoUrl === "string" ? jsonBody.photoUrl : null,
      createdAt: now,
      updatedAt: now
    };
    state.shoesByUser[username] = [shoe, ...state.shoesByUser[username].filter((item) => item.id !== shoe.id)];
    writeLocalState(state);
    return { shoe } as T;
  }
  if (url.pathname.startsWith("/api/shoes/") && method === "PUT") {
    const shoeId = decodeURIComponent(url.pathname.replace("/api/shoes/", ""));
    const existing = state.shoesByUser[username].find((item) => item.id === shoeId);
    const now = new Date().toISOString();
    const shoe: RunningShoe = {
      id: shoeId,
      name: String(jsonBody.name ?? existing?.name ?? "").trim(),
      photoKey: typeof jsonBody.photoKey === "string" ? jsonBody.photoKey : existing?.photoKey ?? null,
      photoUrl: typeof jsonBody.photoUrl === "string" ? jsonBody.photoUrl : existing?.photoUrl ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    };
    state.shoesByUser[username] = [shoe, ...state.shoesByUser[username].filter((item) => item.id !== shoe.id)];
    writeLocalState(state);
    return { shoe } as T;
  }
  if (url.pathname.startsWith("/api/shoes/") && method === "DELETE") {
    const shoeId = decodeURIComponent(url.pathname.replace("/api/shoes/", ""));
    state.shoesByUser[username] = state.shoesByUser[username].filter((item) => item.id !== shoeId);
    state.runsByUser[username] = state.runsByUser[username].map((run) => (run.shoeId === shoeId ? { ...run, shoeId: null } : run));
    writeLocalState(state);
    return { ok: true } as T;
  }
  if (url.pathname === "/api/shoe-photo" && method === "POST") {
    const form = init.body instanceof FormData ? init.body : new FormData();
    const shoeId = String(form.get("shoeId") ?? "");
    const file = form.get("photo");
    if (!(file instanceof File)) throw new Error("请选择跑鞋照片。");
    const url = await fileToCompressedDataUrl(file);
    return { key: `local-preview/shoes/${shoeId}/${file.name}`, url } as T;
  }
  if (url.pathname === "/api/weights" && method === "GET") {
    return { weights: [...state.weightsByUser[username]].sort((a, b) => b.date.localeCompare(a.date)) } as T;
  }
  if (url.pathname === "/api/weights" && method === "POST") {
    const previousDate = typeof jsonBody.previousDate === "string" ? jsonBody.previousDate : null;
    const existing = previousDate ? state.weightsByUser[username].find((item) => item.date === previousDate) : undefined;
    const weight = validateWeightPayload(jsonBody, existing);
    if (previousDate && !existing) throw new Error("原体重记录不存在，请刷新后重试。");
    if (state.weightsByUser[username].some((item) => item.date === weight.date && item.date !== previousDate)) {
      throw new Error("该日期已有体重记录，请编辑该条记录，或选择其他日期。");
    }
    state.weightsByUser[username] = [weight, ...state.weightsByUser[username].filter((item) => item.date !== weight.date && item.date !== previousDate)];
    writeLocalState(state);
    return { weight } as T;
  }
  if (url.pathname === "/api/weights" && method === "DELETE") {
    const date = url.searchParams.get("date");
    if (!date) throw new Error("缺少体重记录日期。");
    state.weightsByUser[username] = state.weightsByUser[username].filter((item) => item.date !== date);
    writeLocalState(state);
    return { ok: true } as T;
  }
  if (url.pathname === "/api/uploads" && method === "POST") {
    const form = init.body instanceof FormData ? init.body : new FormData();
    const files = form.getAll("screenshots").filter((item): item is File => item instanceof File);
    return { keys: files.map((file, index) => `local-preview/screenshots/${Date.now()}-${index}-${file.name}`) } as T;
  }
  if (url.pathname === "/api/predictions") {
    const targetDistanceKm = Number(url.searchParams.get("targetDistanceKm") ?? 21.0975);
    const targetFinishSec = url.searchParams.get("targetFinishSec") ? Number(url.searchParams.get("targetFinishSec")) : null;
    const targetDate = url.searchParams.get("targetDate");
    return {
      prediction: buildPrediction(state.runsByUser[username], state.weightsByUser[username], targetDistanceKm, {
        targetFinishSec,
        targetDate,
        runnerProfile: state.runnerProfilesByUser[username]
      })
    } as T;
  }

  throw new Error("本地预览暂不支持这个 API。");
}

const MAX_SHOE_PHOTO_BYTES = 4 * 1024 * 1024;
const ALLOWED_SHOE_PHOTO_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/heic", "image/heif"]);

async function prepareScreenshotForUpload(file: File): Promise<File> {
  const mime = file.type.split(";", 1)[0].trim().toLowerCase();
  if (typeof document === "undefined" || file.size <= 220 * 1024 || (mime !== "image/jpeg" && mime !== "image/png" && mime !== "image/webp")) {
    return file;
  }
  try {
    const image = "createImageBitmap" in window ? await createImageBitmap(file) : await loadImageFromFile(file);
    const maxSide = 1600;
    const longest = Math.max(image.width, image.height);
    const scale = Math.min(1, maxSide / Math.max(1, longest));
    const width = Math.max(1, Math.round(image.width * scale));
    const height = Math.max(1, Math.round(image.height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) {
      if ("close" in image) image.close();
      return file;
    }
    context.drawImage(image, 0, 0, width, height);
    if ("close" in image) image.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.82));
    if (!blob || blob.size >= file.size) return file;
    const baseName = file.name.replace(/\.[^.]+$/, "") || "screenshot";
    return new File([blob], `${baseName}.jpg`, { type: "image/jpeg" });
  } catch {
    return file;
  }
}

async function prepareShoePhotoForUpload(file: File): Promise<File> {
  const mime = file.type.split(";", 1)[0].trim().toLowerCase();
  if (!ALLOWED_SHOE_PHOTO_TYPES.has(mime)) {
    throw new Error("跑鞋照片仅支持 JPG、PNG、WebP、HEIC 或 HEIF 格式。");
  }
  if (typeof document === "undefined" || (mime !== "image/jpeg" && mime !== "image/png" && mime !== "image/webp")) {
    if (file.size > MAX_SHOE_PHOTO_BYTES) throw new Error("跑鞋照片超过 4 MB，请选择更小的图片。");
    return file;
  }
  const image = "createImageBitmap" in window ? await createImageBitmap(file) : await loadImageFromFile(file);
  const maxSide = 1200;
  const longest = Math.max(image.width, image.height);
  if (file.size <= 1.5 * 1024 * 1024 && longest <= maxSide) {
    if ("close" in image) image.close();
    return file;
  }
  const scale = Math.min(1, maxSide / Math.max(1, longest));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) {
    if ("close" in image) image.close();
    if (file.size > MAX_SHOE_PHOTO_BYTES) throw new Error("当前浏览器无法压缩图片，请换一张小于 4 MB 的图片。");
    return file;
  }
  context.drawImage(image, 0, 0, width, height);
  if ("close" in image) image.close();
  let hasAlpha = false;
  if (mime === "image/png" || mime === "image/webp") {
    const pixels = context.getImageData(0, 0, width, height).data;
    for (let i = 3; i < pixels.length; i += 4) {
      if (pixels[i] < 255) { hasAlpha = true; break; }
    }
  }
  const targetType = hasAlpha ? "image/png" : "image/jpeg";
  const targetExt = hasAlpha ? "png" : "jpg";
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, targetType, hasAlpha ? undefined : 0.84));
  if (!blob) {
    if (file.size > MAX_SHOE_PHOTO_BYTES) throw new Error("跑鞋照片超过 4 MB，请选择更小的图片。");
    return file;
  }
  if (blob.size > MAX_SHOE_PHOTO_BYTES) {
    throw new Error("压缩后的跑鞋照片仍超过 4 MB，请换一张更小的图片。");
  }
  const baseName = file.name.replace(/\.[^.]+$/, "") || "shoe-photo";
  return new File([blob], `${baseName}.${targetExt}`, { type: targetType });
}

async function fileToCompressedDataUrl(file: File): Promise<string> {
  const image =
    "createImageBitmap" in window ? await createImageBitmap(file) : await loadImageFromFile(file);
  const maxSide = 900;
  const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) {
    if ("close" in image) image.close();
    throw new Error("当前浏览器无法压缩图片，请换一张更小的图片。");
  }
  context.drawImage(image, 0, 0, width, height);
  if ("close" in image) image.close();
  const pixels=context.getImageData(0,0,width,height).data;
  for(let i=3;i<pixels.length;i+=4) if(pixels[i]<255)return canvas.toDataURL("image/png");
  return canvas.toDataURL("image/jpeg", 0.72);
}

function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
      URL.revokeObjectURL(url);
      resolve(image);
    };
    image.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("读取跑鞋照片失败，请换一张图片。"));
    };
    image.src = url;
  });
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const localPreview = isLocalPreviewHost();
  const localAiServerRequest = localPreview && (path === "/api/ai-settings/deepseek" || path === "/api/ai-prediction");
  if (localPreview && path.startsWith("/api/") && !localAiServerRequest) {
    return localPreviewRequest<T>(path, init);
  }
  let effectiveInit = init;
  if (localAiServerRequest) {
    const state = readLocalState();
    const username = requireLocalUsername(state);
    let body = init.body;
    if (path === "/api/ai-prediction" && typeof body === "string") {
      body = JSON.stringify({
        ...JSON.parse(body),
        localPreviewData: {
          runs: state.runsByUser[username] ?? [],
          weights: state.weightsByUser[username] ?? [],
          profile: state.runnerProfilesByUser[username] ?? null
        }
      });
    }
    effectiveInit = {
      ...init,
      body,
      headers: { ...(init.headers ?? {}), "X-Local-Preview-User": username }
    };
  }
  let response: Response;
  try {
    response = await fetch(path, {
      ...effectiveInit,
      credentials: "include",
      headers: {
        ...(effectiveInit.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
        ...(effectiveInit.headers ?? {})
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`浏览器无法连接服务器接口：${path}。原因：${message || "未知网络错误"}。请检查网络、Netlify 是否在线，或稍后重试。`);
  }
  const data = (await response.json().catch(() => null)) as (T & { error?: string; status?: number }) | null;
  if (!response.ok) {
    const serverMessage = data?.error;
    const statusText = response.statusText ? ` ${response.statusText}` : "";
    throw Object.assign(new Error(serverMessage ?? `服务器请求失败：${response.status}${statusText}。接口：${path}`), {status: response.status});
  }
  if (!data) {
    throw new Error(`服务器返回的内容不是有效 JSON。接口：${path}，状态：${response.status}。`);
  }
  return data;
}

export const api = {
  me: () => request<{ user: PublicUser | null }>("/api/me"),
  register: (payload: { username: string; password: string; inviteCode: string }) =>
    request<{ user: PublicUser }>("/api/auth/register", { method: "POST", body: JSON.stringify(payload) }),
  login: (payload: { username: string; password: string }) =>
    request<{ user: PublicUser }>("/api/auth/login", { method: "POST", body: JSON.stringify(payload) }),
  logout: () => request<{ ok: boolean }>("/api/auth/logout", { method: "POST" }),
  getRunnerProfile: () => request<{ profile: RunnerProfile | null }>("/api/runner-profile"),
  saveRunnerProfile: (profile: RunnerProfile) =>
    request<{ profile: RunnerProfile }>("/api/runner-profile", { method: "PUT", body: JSON.stringify(profile) }),
  getDeepseekSettings: () => request<{ deepseek: DeepseekKeyStatus }>("/api/ai-settings/deepseek"),
  saveDeepseekKey: (apiKey: string) =>
    request<{ deepseek: DeepseekKeyStatus }>("/api/ai-settings/deepseek", { method: "PUT", body: JSON.stringify({ apiKey }) }),
  saveDeepseekPrompt: (customPrompt: string) =>
    request<{ deepseek: DeepseekKeyStatus }>("/api/ai-settings/deepseek", { method: "PATCH", body: JSON.stringify({ customPrompt }) }),
  deleteDeepseekKey: () =>
    request<{ deepseek: DeepseekKeyStatus }>("/api/ai-settings/deepseek", { method: "DELETE" }),
  listRuns: () => request<{ runs: RunningRecord[] }>("/api/runs"),
  createRun: (run: RunningRecord) => request<{ run: RunningRecord }>("/api/runs", { method: "POST", body: JSON.stringify(run) }),
  updateRun: (run: RunningRecord) =>
    request<{ run: RunningRecord }>(`/api/runs/${encodeURIComponent(run.id)}`, { method: "PUT", body: JSON.stringify(run) }),
  deleteRun: (runId: string) => request<{ ok: boolean }>(`/api/runs/${encodeURIComponent(runId)}`, { method: "DELETE" }),
  listShoes: () => request<{ shoes: RunningShoe[] }>("/api/shoes"),
  createShoe: (shoe: RunningShoe) => request<{ shoe: RunningShoe }>("/api/shoes", { method: "POST", body: JSON.stringify(shoe) }),
  updateShoe: (shoe: RunningShoe) =>
    request<{ shoe: RunningShoe }>(`/api/shoes/${encodeURIComponent(shoe.id)}`, { method: "PUT", body: JSON.stringify(shoe) }),
  deleteShoe: (shoeId: string) => request<{ ok: boolean }>(`/api/shoes/${encodeURIComponent(shoeId)}`, { method: "DELETE" }),
  uploadShoePhoto: async (shoeId: string, photo: File) => {
    const prepared = await prepareShoePhotoForUpload(photo);
    const form = new FormData();
    form.set("shoeId", shoeId);
    form.set("photo", prepared);
    return request<{ key: string; url: string | null }>("/api/shoe-photo", { method: "POST", body: form });
  },
  listWeights: () => request<{ weights: WeightRecord[] }>("/api/weights"),
  savePredictionTarget: (target: PredictionTargetConfig) =>
    request<{ profile: RunnerProfile }>("/api/runner-profile", { method: "PATCH", body: JSON.stringify({ predictionTarget: target }) }),
  saveWeight: (weight: Pick<WeightRecord, "date" | "weightKg"> & { previousDate?: string }) =>
    request<{ weight: WeightRecord }>("/api/weights", { method: "POST", body: JSON.stringify(weight) }),
  deleteWeight: (date: string) => request<{ ok: boolean }>(`/api/weights?date=${encodeURIComponent(date)}`, { method: "DELETE" }),
  uploadScreenshots: async (runId: string, files: File[]) => {
    const prepared = await Promise.all(files.map(prepareScreenshotForUpload));
    const form = new FormData();
    form.set("runId", runId);
    prepared.forEach((file) => form.append("screenshots", file));
    return request<{ keys: string[] }>("/api/uploads", { method: "POST", body: form });
  },
  prediction: (params: { targetDistanceKm: number; targetFinishSec?: number | null; targetDate?: string | null }) => {
    const searchParams = new URLSearchParams({ targetDistanceKm: String(params.targetDistanceKm) });
    if (params.targetFinishSec) {
      searchParams.set("targetFinishSec", String(params.targetFinishSec));
    }
    if (params.targetDate) {
      searchParams.set("targetDate", params.targetDate);
    }
    return request<{ prediction: PredictionResult }>(`/api/predictions?${searchParams.toString()}`);
  },
  aiPrediction: (params: {
    kind: "current" | "standard" | "deep";
    targetDistanceKm: number;
    targetFinishSec?: number | null;
    targetDate?: string | null;
    force?: boolean;
    cacheOnly?: boolean;
  }) => request<{
    analysis: AiPredictionAnalysis | AiDeepAnalysis | null;
    standard?: AiPredictionAnalysis;
    proCacheStatus?: "restored" | "missing" | "outdated" | "target-date-passed" | "target-date-required";
  }>("/api/ai-prediction", {
    method: "POST",
    body: JSON.stringify(params)
  })
};

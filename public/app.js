const $ = (id) => document.getElementById(id);
const loginView = $("loginView"), appView = $("appView");
let recordings = [];

async function api(url, options = {}) {
  const response = await fetch(url, { credentials: "same-origin", ...options,
    headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(options.headers || {}) } });
  const data = response.status === 204 ? {} : await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}
function showLogin() { loginView.classList.remove("hidden"); appView.classList.add("hidden"); }
function showApp() { loginView.classList.add("hidden"); appView.classList.remove("hidden"); }
async function loadVoices() {
  const select = $("voice");
  try {
    const data = await api("/api/voices");
    select.innerHTML = '<option value="">Choose a voice...</option>' + data.voices.map(v =>
      `<option value="${escapeAttr(v.voice_id)}">${escapeHtml(v.name)}${v.category ? " · " + escapeHtml(v.category) : ""}</option>`).join("");
    if (!data.voices.length) select.innerHTML = '<option value="">No voices found in your account</option>';
  } catch (e) { select.innerHTML = '<option value="">Could not load voices — check ElevenLabs setup</option>'; $("formMessage").textContent = e.message; }
}
function escapeHtml(s) { return String(s).replace(/[&<>"']/g, c => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" }[c])); }
function escapeAttr(s) { return escapeHtml(s); }
async function loadRecordings() {
  const data = await api("/api/calls");
  recordings = data.calls || [];
  $("recordingCount").textContent = recordings.length;
  const target = $("recordings");
  if (!recordings.length) {
    target.innerHTML = '<div class="empty"><div class="empty-icon">♫</div><strong>No recordings yet</strong><p>Your saved AI voice messages will appear here.</p></div>';
    return;
  }
  target.innerHTML = recordings.map(r => `<article class="recording"><div><strong>${escapeHtml(r.voiceName || "AI Voice")}</strong><p>${escapeHtml(r.text)}</p><small>${new Date(r.createdAt).toLocaleString()} · ${escapeHtml(r.status)} ${r.to ? " · " + escapeHtml(r.to) : ""}</small><audio controls preload="none" src="${escapeAttr(r.audioUrl)}"></audio></div><div class="recording-actions"><button class="delete" data-delete="${escapeAttr(r.id)}">Delete</button></div></article>`).join("");
  target.querySelectorAll("[data-delete]").forEach(button => button.addEventListener("click", async () => {
    if (!confirm("Delete this saved recording?")) return;
    try { await api("/api/calls/" + encodeURIComponent(button.dataset.delete), { method: "DELETE" }); await loadRecordings(); }
    catch (e) { alert(e.message); }
  }));
}
async function init() {
  try {
    const session = await api("/api/session");
    if (!session.authenticated) return showLogin();
    showApp();
    await Promise.all([loadVoices(), loadRecordings()]);
  } catch { showLogin(); }
}
$("loginForm").addEventListener("submit", async e => {
  e.preventDefault(); $("loginError").textContent = "";
  try { await api("/api/login", { method: "POST", body: JSON.stringify({ password: $("password").value }) }); $("password").value = ""; await init(); }
  catch (err) { $("loginError").textContent = err.message; }
});
$("logoutBtn").addEventListener("click", async () => { await api("/api/logout", { method: "POST" }); showLogin(); });
$("refreshBtn").addEventListener("click", () => loadRecordings().catch(e => alert(e.message)));
$("script").addEventListener("input", () => $("charCount").textContent = $("script").value.length + " / 1,200");
$("callForm").addEventListener("submit", async e => {
  e.preventDefault();
  const button = $("generateBtn"), message = $("formMessage");
  message.className = "form-message"; message.textContent = "Generating your AI voice and placing the call...";
  button.disabled = true;
  try {
    const result = await api("/api/create-call", { method: "POST", body: JSON.stringify({
      text: $("script").value, voiceId: $("voice").value, to: $("phone").value.replace(/[\s()-]/g, ""),
      consent: $("consent").checked
    }) });
    message.textContent = "Voice recording saved. Call status: " + result.status;
    $("script").value = ""; $("charCount").textContent = "0 / 1,200"; $("consent").checked = false;
    await loadRecordings();
    $("library").scrollIntoView({ behavior: "smooth" });
  } catch (err) { message.className = "form-message error"; message.textContent = err.message; }
  finally { button.disabled = false; }
});
document.querySelectorAll("[data-scroll]").forEach(button => button.addEventListener("click", () => $(button.dataset.scroll).scrollIntoView({ behavior: "smooth" })));
init();

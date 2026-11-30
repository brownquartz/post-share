// pages/posts/[id]/edit.js
import { useRouter } from "next/router";
import { useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import CryptoJS from "crypto-js";
import { API_BASE } from "../../../lib/apiBase";
import { useAuth } from "../../../context/AuthContext";

const ReactQuill = dynamic(() => import("react-quill-new"), { ssr: false });

const quillModules = {
  toolbar: {
    container: [
      [{ header: [1, 2, 3, false] }],
      ['bold', 'italic', 'underline', 'strike'],
      [{ list: 'ordered' }, { list: 'bullet' }],
      ['link', 'image'],
      ['clean'],
    ],
    handlers: {
      image() {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'image/*';
        input.click();
        input.onchange = () => {
          const file = input.files?.[0];
          if (!file) return;
          if (file.size > 5 * 1024 * 1024) { alert('画像サイズは5MB以下にしてください'); return; }
          const reader = new FileReader();
          reader.onload = (e) => {
            const quill = this.quill;
            const range = quill.getSelection(true);
            quill.insertEmbed(range.index, 'image', e.target.result);
            quill.setSelection(range.index + 1);
          };
          reader.readAsDataURL(file);
        };
      }
    }
  }
};

export default function EditPostPage() {
  const router = useRouter();
  const { user } = useAuth();
  const { id, aid } = router.query;

  const [title, setTitle] = useState("");
  const [html, setHtml] = useState("");
  const [viewPolicy, setViewPolicy] = useState("");
  const [editPolicy, setEditPolicy] = useState("anyone");
  const [newViewPassword, setNewViewPassword] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [attachments, setAttachments] = useState([]);

  const oldHash = useMemo(() => {
    if (typeof window === "undefined") return "";
    return aid ? sessionStorage.getItem(`view:post:${aid}`) || sessionStorage.getItem(`view:${aid}`) || "" : "";
  }, [aid]);

  const postId = useMemo(() => (aid ? String(aid).trim() : ""), [aid]);
  const isPasswordPost = viewPolicy === "public_password";

  useEffect(() => {
    if (!id || !aid) return;
    (async () => {
      try {
        setLoading(true); setError("");
        const qs = new URLSearchParams({ postId });
        if (oldHash) { qs.set("password", oldHash); qs.set("postPassword", oldHash); }
        const res = await fetch(`${API_BASE}/api/posts/${id}?${qs}`, { credentials: "include" });
        if (!res.ok) {
          const data = await res.json().catch(() => ({}));
          throw new Error(data.message || `Load failed (${res.status})`);
        }
        const post = await res.json();
        setTitle(post.title || "");
        setEditPolicy(post.editPolicy || "anyone");
        setViewPolicy(post.viewPolicy || "public_open");

        const rawAtts = Array.isArray(post.attachments) ? post.attachments : [];
        if (post.viewPolicy === "public_password") {
          if (!oldHash) { setError("認証情報がありません（検索画面からパスワードを入力して入り直してください）"); return; }
          const bytes = CryptoJS.AES.decrypt(post.content, oldHash);
          const decoded = bytes.toString(CryptoJS.enc.Utf8);
          if (!decoded) throw new Error("復号に失敗しました（パスワードを確認）");
          setHtml(decoded);
          setAttachments(rawAtts.map(att => {
            try {
              const dec = CryptoJS.AES.decrypt(att.data, oldHash).toString(CryptoJS.enc.Utf8);
              return { ...att, data: dec };
            } catch { return att; }
          }));
        } else {
          setHtml(post.content || "");
          setAttachments(rawAtts);
        }
      } catch (e) { setError(e.message || "Error"); }
      finally { setLoading(false); }
    })();
  }, [id, aid, postId, oldHash]);

  function addFiles(files) {
    for (const file of files) {
      if (file.size > 5 * 1024 * 1024) { alert(`${file.name}は5MB以下にしてください`); continue; }
      const reader = new FileReader();
      reader.onload = (ev) => {
        const base64 = ev.target.result.split(',')[1];
        setAttachments(prev => [...prev, { name: file.name, type: file.type, size: file.size, data: base64 }]);
      };
      reader.readAsDataURL(file);
    }
  }

  function handleImageSelect(e) { addFiles(Array.from(e.target.files || [])); e.target.value = ''; }
  function handleFileSelect(e) { addFiles(Array.from(e.target.files || [])); e.target.value = ''; }
  function removeAttachment(idx) { setAttachments(prev => prev.filter((_, i) => i !== idx)); }
  function formatFileSize(bytes) {
    if (!bytes) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  async function handleSave(e) {
    e.preventDefault?.();
    try {
      setSaving(true); setError("");
      if (!title.trim()) throw new Error("タイトルを入力してください");
      if (!html.trim()) throw new Error("内容を入力してください");

      const qs = new URLSearchParams();
      if (postId && oldHash) { qs.set("postId", postId); qs.set("password", oldHash); }

      const body = { title, content: html, editPolicy };

      if (isPasswordPost) {
        const newHash = newViewPassword ? CryptoJS.SHA256(newViewPassword).toString() : oldHash;
        body.content = CryptoJS.AES.encrypt(html, newHash).toString();
        body.attachments = attachments.map(a => ({ ...a, data: CryptoJS.AES.encrypt(a.data, newHash).toString() }));
        if (newViewPassword) {
          body.newPassword = newHash;
          sessionStorage.setItem(`view:${aid}`, newHash);
          sessionStorage.setItem(`view:post:${aid}`, newHash);
        }
      } else {
        body.attachments = attachments;
      }

      const res = await fetch(`${API_BASE}/api/posts/${id}?${qs.toString()}`, {
        method: "PUT", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.message || `Save failed (${res.status})`);
      router.push(`/posts/${id}?aid=${encodeURIComponent(postId)}`);
    } catch (e) { setError(e.message || "Error"); }
    finally { setSaving(false); }
  }

  const imageAtts = attachments.filter(a => a.type?.startsWith('image/'));
  const fileAtts  = attachments.filter(a => !a.type?.startsWith('image/'));

  return (
    <main className="page-wrap">
      <div className="flex items-center justify-between gap-3 mb-6">
        <h1 className="page-title mb-0">投稿を編集</h1>
        <div className="flex gap-2">
          <button type="button" onClick={() => router.back()} className="btn-ghost btn-sm">キャンセル</button>
          <button type="button" onClick={handleSave} disabled={saving} className="btn-primary btn-sm disabled:opacity-60">
            {saving ? "保存中…" : "保存"}
          </button>
        </div>
      </div>

      {loading && <p className="text-secondary text-sm">読み込み中…</p>}
      {error   && <p className="text-error">{error}</p>}

      {!loading && !error && (
        <form onSubmit={handleSave} className="space-y-5">
          <div>
            <label className="label">タイトル</label>
            <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} required />
          </div>

          <div>
            <label className="label">内容</label>
            <div className="quill-wrap rich-quill">
              <ReactQuill theme="snow" value={html} onChange={setHtml} modules={quillModules} />
            </div>
          </div>

          <div className="space-y-3">
            <label className="label">添付</label>
            <div className="flex gap-3">
              <label className="btn-ghost btn-sm cursor-pointer inline-flex items-center gap-1.5">
                🖼 画像
                <input type="file" multiple accept="image/*" className="hidden" onChange={handleImageSelect} />
              </label>
              <label className="btn-ghost btn-sm cursor-pointer inline-flex items-center gap-1.5">
                📎 ファイル
                <input type="file" multiple accept="application/*,text/*,audio/*,video/*,.pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip,.csv" className="hidden" onChange={handleFileSelect} />
              </label>
            </div>
            {imageAtts.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {attachments.map((att, i) => att.type?.startsWith('image/') ? (
                  <div key={i} className="relative group w-20 h-20">
                    <img src={`data:${att.type};base64,${att.data}`} alt={att.name} className="w-full h-full object-cover rounded-lg border border-gray-200 dark:border-gray-700" />
                    <button type="button" onClick={() => removeAttachment(i)} className="absolute top-0.5 right-0.5 w-5 h-5 bg-black/60 text-white text-xs rounded-full items-center justify-center hidden group-hover:flex">×</button>
                  </div>
                ) : null)}
              </div>
            )}
            {fileAtts.length > 0 && (
              <ul className="space-y-1">
                {attachments.map((att, i) => !att.type?.startsWith('image/') ? (
                  <li key={i} className="flex items-center gap-2 text-sm text-secondary">
                    <span className="truncate max-w-xs">{att.name}</span>
                    <span className="text-xs text-muted shrink-0">({formatFileSize(att.size)})</span>
                    <button type="button" onClick={() => removeAttachment(i)} className="text-xs text-red-400 hover:text-red-300 shrink-0">×</button>
                  </li>
                ) : null)}
              </ul>
            )}
          </div>

          <div>
            <label className="label">編集・削除権限</label>
            <div className="flex flex-wrap gap-3">
              <label className="radio-label"><input type="radio" name="policy" value="none" checked={editPolicy === "none"} onChange={() => setEditPolicy("none")} /><span>なし</span></label>
              <label className={user ? "radio-label" : "radio-dim"}><input type="radio" name="policy" value="owner" disabled={!user} checked={editPolicy === "owner"} onChange={() => setEditPolicy("owner")} /><span>作成者のみ</span></label>
              {isPasswordPost && (
                <label className="radio-label"><input type="radio" name="policy" value="password" checked={editPolicy === "password"} onChange={() => setEditPolicy("password")} /><span>パスワード保持者</span></label>
              )}
            </div>
          </div>

          {isPasswordPost && (
            <div>
              <label className="label">閲覧パスワードを変更 <span className="text-muted font-normal">(任意)</span></label>
              <input className="input" type="password" value={newViewPassword} onChange={(e) => setNewViewPassword(e.target.value)} placeholder="空白の場合は現在のパスワードを維持" />
            </div>
          )}

          <div className="flex gap-2 pt-2">
            <button type="button" onClick={() => router.back()} className="btn-ghost">キャンセル</button>
            <button type="submit" disabled={saving} className="btn-primary disabled:opacity-60">
              {saving ? "保存中…" : "保存"}
            </button>
          </div>
        </form>
      )}
    </main>
  );
}
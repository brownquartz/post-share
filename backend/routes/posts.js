// backend/routes/posts.js
const express = require("express");
const router = express.Router();
const pool = require("../db");
const {
  parseIntParam,
  requireQueryFields,
  requireBodyFields,
  queryCatch,
  beforeProcess,
} = require("../utils/routeTools");

const {
  getFlags, canView, canEdit, canDelete,
  canCommentCreate, canCommentModerate,
} = require("../utils/policy");

// 一覧：キーワード検索（q） または postId で絞込み（password は任意）
router.get(
  "/",
  queryCatch("GET /api/posts", async (req, res) => {
    const q = req.query.q ? String(req.query.q).trim() : null;

    // キーワード検索モード
    if (q && !req.query.postId) {
      const { rows } = await pool.query(
        `SELECT id, title, content, post_id, post_password_hash,
                owner_user_id, view_policy, edit_policy, delete_policy,
                comment_create_policy, comment_moderate_policy,
                created_at AS "createdAt", expires_at AS "expiresAt"
           FROM posts
          WHERE view_policy = 'public_open'
            AND (title ILIKE $1 OR post_id ILIKE $1)
            AND (expires_at IS NULL OR expires_at > NOW())
          ORDER BY created_at DESC
          LIMIT 30`,
        [`%${q}%`]
      );
      return res.json(rows.map(r => ({
        id: r.id,
        title: r.title,
        content: r.content,
        postId: r.post_id,
        createdAt: r.createdAt,
        expiresAt: r.expiresAt,
        editPolicy: r.edit_policy,
        viewPolicy: r.view_policy,
        ownerUserId: r.owner_user_id,
      })));
    }

    // postId モード（既存の動作）
    if (!req.query.postId) {
      return res.status(400).json({ status: "error", message: "postId or q is required" });
    }

    const postId = String(req.query.postId || "").trim();
    const password  = req.query.postpassword || req.query.password || "";

    const { rows } = await pool.query(
      `SELECT id, title, content, post_id, post_password_hash,
              owner_user_id, view_policy, edit_policy, delete_policy,
              comment_create_policy, comment_moderate_policy,
              created_at AS "createdAt", expires_at AS "expiresAt"
         FROM posts
        WHERE post_id = $1
        ORDER BY created_at DESC`,
      [postId]
    );

    // 友だちIDリストを取得（ログイン時のみ）
    let friendIds = [];
    if (req.user) {
      try {
        const { rows: fRows } = await pool.query(
          `SELECT CASE WHEN from_user_id = $1 THEN to_user_id ELSE from_user_id END AS id
           FROM friendships WHERE (from_user_id = $1 OR to_user_id = $1) AND status = 'accepted'`,
          [req.user.id]
        );
        friendIds = fRows.map(r => Number(r.id));
      } catch {}
    }

    // flags を計算して canView でサーバ側もフィルタ
    const out = [];
    for (const r of rows) {
      const flags = getFlags(req, r, { postId, postPassword: password, friendIds });
      if (!canView(r, flags)) continue;

      out.push({
        id: r.id,
        title: r.title,
        content: r.content,
        postId: r.post_id,
        createdAt: r.createdAt,
        expiresAt: r.expiresAt,
        editPolicy: r.edit_policy,
        viewPolicy: r.view_policy,
        ownerUserId: r.owner_user_id,
        canEdit: canEdit(r, flags),
        canDelete: canDelete(r, flags),
        canComment: canCommentCreate(r, flags),
      });
    }

    return res.json(out);
  })
);

// ログインユーザーが owner の投稿一覧
router.get(
  "/my",
  queryCatch("GET /api/posts/my", async (req, res) => {
    if (!req.user) {
      return res.status(401).json({ status: "error", message: "Login required" });
    }
    const userId = req.user.id;
    const username = req.user.username;
    // myId=1: owner_user_id=自分 AND post_id=自分のusername
    const myIdOnly = req.query.myId === "1";

    const params = myIdOnly ? [userId, username] : [userId];
    const { rows } = await pool.query(
      `SELECT p.id, p.title, p.post_id, p.view_policy, p.edit_policy, p.delete_policy,
              p.owner_user_id, p.created_at AS "createdAt", p.expires_at AS "expiresAt",
              EXISTS (
                SELECT 1 FROM favorites f WHERE f.user_id = $1 AND f.post_id = p.id
              ) AS "isFavorited"
         FROM posts p
        WHERE p.owner_user_id = $1
          AND (p.expires_at IS NULL OR p.expires_at > NOW())
          ${myIdOnly ? "AND p.post_id = $2" : ""}
        ORDER BY p.created_at DESC
        LIMIT 200`,
      params
    );

    const items = rows.map((r) => {
      const flags = getFlags(req, r, {});
      return {
        id: r.id,
        postId: r.post_id,
        title: r.title,
        viewPolicy: r.view_policy,
        editPolicy: r.edit_policy,
        createdAt: r.createdAt,
        expiresAt: r.expiresAt,
        isFavorited: r.isFavorited,
        canView: canView(r, flags),
        canEdit: canEdit(r, flags),
        canDelete: canDelete(r, flags),
      };
    });

    return res.json({ items });
  })
);

// 詳細
router.get(
  "/:id",
  beforeProcess(parseIntParam("id")),
  queryCatch("GET /api/posts/:id", async (req, res) => {
    const id = req.params.id;
    const postId = String(req.query.postId || "").trim();
    const password  = req.query.postPassword || req.query.password || "";

    const q = await pool.query(
      `SELECT id, title, content, post_id, post_password_hash,
              owner_user_id, view_policy, edit_policy, delete_policy,
              comment_create_policy, comment_moderate_policy,
              created_at AS "createdAt", expires_at AS "expiresAt",
              attachments
         FROM posts WHERE id = $1`,
      [id]
    );
    if (q.rowCount === 0) return res.status(404).json({ status: "error", message: "Not found" });

    const p = q.rows[0];

    let friendIds = [];
    if (req.user) {
      try {
        const { rows: fRows } = await pool.query(
          `SELECT CASE WHEN from_user_id = $1 THEN to_user_id ELSE from_user_id END AS id
           FROM friendships WHERE (from_user_id = $1 OR to_user_id = $1) AND status = 'accepted'`,
          [req.user.id]
        );
        friendIds = fRows.map(r => Number(r.id));
      } catch {}
    }

    const flags = getFlags(req, p, { postId, postPassword: password, friendIds });

    if (!canView(p, flags)) {
      return res.status(401).json({ status: "error", message: "Unauthorized" });
    }

    return res.json({
      id: p.id,
      title: p.title,
      content: p.content,
      postId: p.post_id,
      createdAt: p.createdAt,
      expiresAt: p.expiresAt,
      viewPolicy: p.view_policy,
      editPolicy: p.edit_policy,
      ownerUserId: p.owner_user_id,
      canEdit: canEdit(p, flags),
      canDelete: canDelete(p, flags),
      canComment: canCommentCreate(p, flags),
      canModerateComments: canCommentModerate(p, flags),
      attachments: p.attachments || [],
    });
  })
);

// 作成：editPolicy を受け取り、owner_user_id を設定
router.post(
  "/",
  beforeProcess(requireBodyFields(["title", "content", "postId", "viewPolicy"])),
  queryCatch("POST /api/posts", async (req, res) => {
    let {
      title, content,
      postId, postPassword,
      viewPolicy, editPolicy, deletePolicy,
      commentCreatePolicy, commentModeratePolicy,
    } = req.body;

    postId = String(postId ?? "").trim();

    // normalize (安全側)
    const viewSet = new Set(["public_open","public_password","friends","owner","locked"]);
    if (!viewSet.has(viewPolicy)) viewPolicy = "public_password";

    const mutSet  = new Set(["none","owner","friends","password"]);
    if (!mutSet.has(editPolicy))   editPolicy   = "owner";
    if (!mutSet.has(deletePolicy)) deletePolicy = editPolicy;

    const comSet  = new Set(["none","owner","friends","anyone"]);
    if (!comSet.has(commentCreatePolicy))   commentCreatePolicy   = "anyone";
    if (!comSet.has(commentModeratePolicy)) commentModeratePolicy = "owner";

    // public_password のみパス必須
    let viewPasswordHash = null;
    const raw = req.body.postPassword ?? req.body.password; // 新優先
    if (viewPolicy === "public_password") {
      if (!raw || !/^[0-9a-f]{64}$/i.test(raw)) {
        return res.status(400).json({ status:"error", message:"Missing or invalid postPassword" });
      }
      viewPasswordHash = raw.toLowerCase();
    }

    // ログイン必須条件（それ以外は未ログインOK）
    const needsLogin =
      viewPolicy === "owner" || viewPolicy === "friends" ||
      ["owner","friends","password"].some(v => [editPolicy, deletePolicy].includes(v)) ||
      ["owner","friends"].some(v => [commentCreatePolicy, commentModeratePolicy].includes(v));

    const userId = (req.user?.id ?? req.user?.uid) ?? null;
    if (needsLogin && !userId) {
      return res.status(401).json({ status:"error", message:"Login required" });
    }

    // ※ レガシーの any/locked→変換は削除（不要＆副作用で needsLogin が立つのを防ぐ）

    const { rows } = await pool.query(
      `INSERT INTO posts
         (title, content,
          post_id, post_password_hash,
          view_policy, edit_policy, delete_policy,
          comment_create_policy, comment_moderate_policy,
          owner_user_id, attachments)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
       RETURNING id`,
      [
        title, content,
        postId, viewPasswordHash,
        viewPolicy, editPolicy, deletePolicy,
        commentCreatePolicy, commentModeratePolicy,
        userId,
        JSON.stringify(Array.isArray(req.body.attachments) ? req.body.attachments : []),
      ]
    );

    return res.status(201).json({ status:"ok", post: rows[0] });
  })
);

// 更新（タイトル/本文/ポリシー/閲覧PW）：権限チェック必須
router.put(
  "/:id",
  beforeProcess(parseIntParam("id")),
  queryCatch("PUT /api/posts/:id", async (req, res) => {
    const id = req.params.id;

    const q = await pool.query(
      `SELECT id, post_id, post_password_hash, owner_user_id,
              view_policy, edit_policy, delete_policy,
              comment_create_policy, comment_moderate_policy
         FROM posts WHERE id = $1`,
      [id]
    );
    if (q.rowCount === 0) return res.status(404).json({ status: "error", message: "Not found" });

    const current = q.rows[0];
    const postId = String(req.body.postId || req.query.postId || "").trim();
    const password  = req.body.password || req.query.password || "";
    const flags = getFlags(req, current, { postId, password });
    if (!canEdit(current, flags)) {
      return res.status(403).json({ status: "error", message: "Forbidden" });
    }

    const { title, content, editPolicy, newPassword } = req.body;
    const sets = [];
    const vals = [];
    let i = 1;

    if (title   != null) { sets.push(`title = $${i++}`);       vals.push(title); }
    if (content != null) { sets.push(`content = $${i++}`);     vals.push(content); }
    if (editPolicy != null) {
      const mutSet = new Set(["none","owner","friends","password"]);
      const ep = mutSet.has(editPolicy) ? editPolicy : current.edit_policy;
      sets.push(`edit_policy = $${i++}`);   vals.push(ep);
      sets.push(`delete_policy = $${i++}`); vals.push(ep);
    }
    if (newPassword != null && /^[0-9a-f]{64}$/i.test(newPassword)) {
      sets.push(`post_password_hash = $${i++}`);
      vals.push(newPassword.toLowerCase());
    }
    if (req.body.attachments != null && Array.isArray(req.body.attachments)) {
      sets.push(`attachments = $${i++}`);
      vals.push(JSON.stringify(req.body.attachments));
    }

    if (sets.length === 0) return res.status(400).json({ status: "error", message: "Nothing to update" });

    vals.push(id);
    await pool.query(`UPDATE posts SET ${sets.join(", ")} WHERE id = $${i}`, vals);
    return res.json({ status: "ok" });
  })
);

// 削除：権限チェック必須
router.delete(
  "/:id",
  beforeProcess(parseIntParam("id")),
  queryCatch("DELETE /api/posts/:id", async (req, res) => {
    const id = req.params.id;

    const q = await pool.query(
      `SELECT id, post_id, post_password_hash, owner_user_id,
              view_policy, edit_policy, delete_policy,
              comment_create_policy, comment_moderate_policy
         FROM posts WHERE id = $1`,
      [id]
    );
    if (q.rowCount === 0) return res.status(404).json({ status: "error", message: "Not found" });

    const current = q.rows[0];
    const postId = String(req.body?.postId || req.query?.postId || "").trim();
    const password  = req.body?.postPassword || req.query?.postPassword || req.body?.password || req.query?.password || "";
    const flags = getFlags(req, current, { postId, postPassword: password });
    if (!canDelete(current, flags)) {
      return res.status(403).json({ status: "error", message: "Forbidden" });
    }

    const r = await pool.query(`DELETE FROM posts WHERE id = $1`, [id]);
    if (r.rowCount === 0) return res.status(404).json({ status: "error", message: "Not found" });
    return res.json({ status: "ok" });
  })
);

const commentsRouter = require("./comments");
router.use("/:id/comments", commentsRouter);

module.exports = router;

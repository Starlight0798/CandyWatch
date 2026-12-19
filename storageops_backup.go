package main

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

func storagePath(s *Store) (string, error) {
	var path string
	if err := s.QueryRow(`SELECT file FROM pragma_database_list WHERE name='main'`).Scan(&path); err != nil {
		return "", err
	}
	if !filepath.IsAbs(path) {
		return "", errors.New("存储操作需要本地 SQLite 文件")
	}
	return path, nil
}

func storageURI(path string) string {
	p := filepath.ToSlash(path)
	if !strings.HasPrefix(p, "/") {
		p = "/" + p
	}
	return (&url.URL{Scheme: "file", Path: p, RawQuery: "mode=rw"}).String()
}

func storageRegular(path string) (os.FileInfo, error) {
	info, err := os.Lstat(path)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("需要普通数据库文件")
	}
	return info, nil
}

func storageStandalone(path string) error {
	for _, suffix := range []string{"-wal", "-shm", "-journal"} {
		_, err := os.Lstat(path + suffix)
		if err == nil {
			return errors.New("存在 SQLite 附属文件，请先停服并完成检查点")
		}
		if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	return nil
}

func storageCheck(path string) (err error) {
	db, err := sql.Open("sqlite", storageURI(path))
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, db.Close()) }()
	var result string
	if err = db.QueryRow(`PRAGMA integrity_check`).Scan(&result); err != nil {
		return err
	}
	if result != "ok" {
		return errors.New("SQLite 完整性检查失败")
	}
	// Check before open() can create missing tables on the staging copy.
	for _, fields := range []string{
		"id,data FROM settings", "id,data FROM states", "id,data FROM retired",
		"id,question FROM rounds", "id,round,monitor,at,data FROM runs",
		"id,channel,monitor,topic,due,attempt,data FROM outbox", "channel,day FROM reports",
		"id,data FROM events", "proof,cursor,removed FROM storage_settings",
		"width,bucket,monitor," + storageColumns("") + " FROM storage_rollups",
	} {
		var n int
		if err = db.QueryRow(`SELECT count(*) FROM (SELECT ` + fields + ` LIMIT 0)`).Scan(&n); err != nil {
			return fmt.Errorf("CandyWatch 表结构不匹配: %w", err)
		}
	}
	// A snapshot may be between batches. Only committed IDs through cursor,
	// including already pruned rows, must appear once at each resolution.
	var consistent bool
	if err = db.QueryRow(`WITH progress AS (
 SELECT cursor,removed,removed+(SELECT count(*) FROM runs WHERE id<=cursor) AS aggregated
 FROM storage_settings WHERE id=1)
 SELECT cursor>=0 AND removed>=0 AND cursor<=coalesce((SELECT max(id) FROM runs),0)
 AND aggregated=coalesce((SELECT sum(samples) FROM storage_rollups WHERE width=3600),0)
 AND aggregated=coalesce((SELECT sum(samples) FROM storage_rollups WHERE width=86400),0)
 FROM progress`).Scan(&consistent); err != nil {
		return err
	}
	if !consistent {
		return errors.New("汇总进度与检测数量不一致")
	}
	return nil
}

const storageStamp = "20060102T150405.000000000Z"

var storageName = regexp.MustCompile(`^(auto|manual)-(\d{8}T\d{6}\.\d{9}Z)\.db$`)

type storageCopy struct {
	Name  string `json:"name"`
	Bytes int64  `json:"bytes"`
	At    int64  `json:"at"`
	Auto  bool   `json:"auto"`
}

func storageCopies(dir string) ([]storageCopy, error) {
	copies := []storageCopy{}
	info, err := os.Lstat(dir)
	if errors.Is(err, os.ErrNotExist) {
		return copies, nil
	}
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, errors.New("备份目录无效")
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		m := storageName.FindStringSubmatch(entry.Name())
		if m == nil {
			continue
		}
		stamp, err := time.Parse(storageStamp, m[2])
		if err != nil {
			return nil, err
		}
		file, err := storageRegular(filepath.Join(dir, entry.Name()))
		if err != nil {
			return nil, err
		}
		copies = append(copies, storageCopy{entry.Name(), file.Size(), stamp.Unix(), m[1] == "auto"})
	}
	sort.Slice(copies, func(i, j int) bool {
		return copies[i].Name[strings.IndexByte(copies[i].Name, '-'):] > copies[j].Name[strings.IndexByte(copies[j].Name, '-'):]
	})
	return copies, nil
}

// Use a separate connection: VACUUM INTO sees one committed WAL snapshot without
// monopolizing the engine's single connection. Publish only closed, checked files.
func storageBackup(ctx context.Context, path string, now time.Time, auto bool, keep int) (err error) {
	dir := path + ".backups"
	if err = os.Mkdir(dir, 0700); err != nil && !errors.Is(err, os.ErrExist) {
		return err
	}
	copies, err := storageCopies(dir)
	if err != nil {
		return err
	}
	kind := "manual-"
	if auto {
		kind = "auto-"
	}
	dest := filepath.Join(dir, kind+now.UTC().Format(storageStamp)+".db")
	stage, err := os.MkdirTemp(dir, ".creating-")
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, os.RemoveAll(stage)) }()
	tmp := filepath.Join(stage, "copy.db")
	db, err := sql.Open("sqlite", storageURI(path))
	if err != nil {
		return err
	}
	_, err = db.ExecContext(ctx, `VACUUM INTO ?`, tmp)
	if err = errors.Join(err, db.Close()); err != nil {
		return err
	}
	if err = os.Chmod(tmp, 0600); err != nil {
		return err
	}
	if err = storageCheck(tmp); err != nil {
		return err
	}
	if err = storageStandalone(tmp); err != nil {
		return err
	}
	if err = os.Link(tmp, dest); err != nil {
		return err
	}
	if auto {
		for _, old := range copies {
			if !old.Auto {
				continue
			}
			keep--
			if keep <= 0 {
				if err = os.Remove(filepath.Join(dir, old.Name)); err != nil {
					return err
				}
			}
		}
	}
	return nil
}

func storageValidateRestore(tmp string, key []byte) (err error) {
	if err = storageCheck(tmp); err != nil {
		return err
	}
	s, err := open(storageURI(tmp), key)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, s.Close()) }()
	if err = storageVerifyKey(s); err != nil {
		return err
	}
	if _, err = storageRead(s); err != nil {
		return err
	}
	_, err = newApp(s)
	return err
}

// No HTTP restore. The operator must stop all writers first, including other
// processes. Never move a main file away from its WAL or reuse stale sidecars.
func restoreStorage(path, backup string, key []byte) (err error) {
	if path == "" || path == ":memory:" || strings.HasPrefix(path, "file:") || len(key) != 32 {
		return errors.New("需要本地目标路径和正确的 CANDY_KEY")
	}
	path, err = filepath.Abs(path)
	if err != nil {
		return err
	}
	source, err := storageRegular(backup)
	if err != nil {
		return err
	}
	if err = storageStandalone(backup); err != nil {
		return err
	}
	target, err := storageRegular(path)
	if err != nil && !errors.Is(err, os.ErrNotExist) {
		return err
	}
	if target != nil && os.SameFile(source, target) {
		return errors.New("不能原地恢复同一文件")
	}
	if err = storageStandalone(path); err != nil {
		return err
	}
	stage, err := os.MkdirTemp(filepath.Dir(path), ".restore-")
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, os.RemoveAll(stage)) }()
	tmp := filepath.Join(stage, "restore.db")
	in, err := os.Open(backup)
	if err != nil {
		return err
	}
	out, err := os.OpenFile(tmp, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return errors.Join(err, in.Close())
	}
	n, err := io.Copy(out, in)
	if err = errors.Join(err, out.Sync(), out.Close(), in.Close()); err != nil {
		return err
	}
	if n != source.Size() || n == 0 {
		return errors.New("备份文件大小异常")
	}
	if err = storageValidateRestore(tmp, key); err != nil {
		return err
	}
	if err = storageStandalone(tmp); err != nil {
		return err
	}
	if err = storageStandalone(path); err != nil {
		return err
	}
	if target != nil {
		current, e := storageRegular(path)
		if e != nil {
			return e
		}
		if !os.SameFile(current, target) || current.ModTime() != target.ModTime() {
			return errors.New("目标文件已变化")
		}
		if err = os.Link(path, path+".before-restore-"+time.Now().UTC().Format(storageStamp)); err != nil {
			return err
		}
		return os.Rename(tmp, path)
	}
	return os.Link(tmp, path)
}

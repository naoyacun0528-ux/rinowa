<?php
declare(strict_types=1);

/** 配布物の検査、差分保存、原子的な置換。SSHからだけ使い、公開領域には置かない。 */
final class DeployFiles
{
    private string $root;
    public function __construct(string $root) {
        $resolved = realpath($root);
        if ($resolved === false || !is_dir($resolved)) throw new RuntimeException('invalid_public_root');
        $this->root = $resolved;
    }

    public function prepare(string $stage): void {
        $manifest = $this->manifest($stage);
        $before = [];
        foreach ($manifest['files'] as $file) {
            $target = $this->target($file['path']);
            $before[$file['path']] = is_file($target) ? hash_file('sha256', $target) : null;
            if ($file['immutable'] && $before[$file['path']] !== null && $before[$file['path']] !== $file['sha256'])
                throw new RuntimeException('immutable_name_collision');
        }
        $this->atomic($stage . '/before.json', json_encode($before, JSON_THROW_ON_ERROR), 0600);
    }

    public function apply(string $stage): void {
        $manifest = $this->manifest($stage);
        $before = json_decode((string) file_get_contents($stage . '/before.json'), true, 512, JSON_THROW_ON_ERROR);
        // 一つでも別作業の変更があれば、ファイルを書き換える前に止める。
        foreach ($manifest['files'] as $file) {
            $target = $this->target($file['path']);
            $now = is_file($target) ? hash_file('sha256', $target) : null;
            if (!array_key_exists($file['path'], $before) || $now !== $before[$file['path']])
                throw new RuntimeException('live_files_changed');
        }
        foreach ($manifest['files'] as $file) {
            $target = $this->target($file['path']);
            if (!$file['immutable'] && is_file($target)) {
                $backup = $stage . '/backup/' . $file['path'];
                if (!is_dir(dirname($backup))) mkdir(dirname($backup), 0700, true);
                if (!copy($target, $backup) || !chmod($backup, 0600)) throw new RuntimeException('backup_failed');
            }
        }
        $written = [];
        try {
            foreach ($manifest['files'] as $file) {
                $target = $this->target($file['path']);
                if (!is_dir(dirname($target)) && !mkdir(dirname($target), 0755, true)) throw new RuntimeException('directory_failed');
                $this->atomic($target, (string) file_get_contents($stage . '/content/' . $file['path']), 0644);
                $written[] = $file;
            }
            $this->atomic($stage . '/applied', gmdate('c'), 0600);
        } catch (Throwable $error) {
            $this->restore($stage, $written, $before);
            throw $error;
        }
    }

    public function rollback(string $stage): void {
        if (is_file($stage . '/announced')) throw new RuntimeException('published_release_requires_new_patch_version');
        $manifest = $this->manifest($stage);
        $before = json_decode((string) file_get_contents($stage . '/before.json'), true, 512, JSON_THROW_ON_ERROR);
        foreach ($manifest['files'] as $file) {
            if ($file['immutable']) continue;
            $target = $this->target($file['path']);
            if (!is_file($target) || hash_file('sha256', $target) !== $file['sha256']) throw new RuntimeException('live_files_changed');
        }
        $this->restore($stage, $manifest['files'], $before);
    }

    /** 直近3世代・30日以内・未公開の世代が参照する不変ファイルを残す。未知の旧版は削除しない。 */
    public function obsolete(string $private, int $now): array {
        $generations = [];
        foreach (glob($private . '/*/manifest.json') ?: [] as $path) {
            if (!preg_match('/^[a-f0-9]{20}$/D', basename(dirname($path)))) continue;
            $manifest = json_decode((string) file_get_contents($path), true, 512, JSON_THROW_ON_ERROR);
            $published = dirname($path) . '/announced';
            $generations[] = ['manifest'=>$manifest,'time'=>is_file($published)?filemtime($published):PHP_INT_MAX];
        }
        usort($generations, fn($a,$b) => $b['time'] <=> $a['time']);
        $keep = []; $candidates = [];
        foreach ($generations as $index => $generation) {
            $retain = $index < 3 || $generation['time'] >= $now - 30 * 86400;
            foreach ($generation['manifest']['files'] as $file) {
                if (!$file['immutable']) continue;
                $this->target($file['path']);
                if ($retain) $keep[$file['path']] = true;
                else $candidates[$file['path']] = $file['sha256'];
            }
        }
        return array_diff_key($candidates, $keep);
    }

    public function prune(array $candidates): void {
        foreach ($candidates as $path => $sha) {
            $target = $this->target($path);
            if (is_file($target) && hash_file('sha256', $target) === $sha && !unlink($target)) throw new RuntimeException('prune_failed');
        }
    }

    private function restore(string $stage, array $files, array $before): void {
        foreach (array_reverse($files) as $file) {
            if ($file['immutable']) continue;
            $target = $this->target($file['path']);
            if ($before[$file['path']] === null) {
                if (is_file($target) && !unlink($target)) throw new RuntimeException('rollback_failed');
            } else {
                $backup = $stage . '/backup/' . $file['path'];
                if (!is_file($backup) || hash_file('sha256', $backup) !== $before[$file['path']]) throw new RuntimeException('backup_corrupted');
                $this->atomic($target, (string) file_get_contents($backup), 0644);
            }
        }
    }

    private function manifest(string $stage): array {
        $manifest = json_decode((string) file_get_contents($stage . '/manifest.json'), true, 512, JSON_THROW_ON_ERROR);
        if (!preg_match('/^\d+\.\d+\.\d+$/D', $manifest['version'] ?? '') || !preg_match('/^[a-f0-9]{20}$/D', $manifest['revision'] ?? '')
            || !is_array($manifest['files'] ?? null) || !$manifest['files']) throw new RuntimeException('invalid_manifest');
        $seen = [];
        foreach ($manifest['files'] as $file) {
            if (!is_string($file['path'] ?? null) || isset($seen[$file['path']]) || !is_bool($file['immutable'] ?? null)) throw new RuntimeException('invalid_manifest');
            $this->target($file['path']);
            $path = $stage . '/content/' . $file['path'];
            if (!is_file($path) || is_link($path) || filesize($path) !== ($file['size'] ?? -1) || hash_file('sha256', $path) !== ($file['sha256'] ?? ''))
                throw new RuntimeException('invalid_staged_file');
            $seen[$file['path']] = true;
        }
        return $manifest;
    }

    private function target(string $path): string {
        if (!preg_match('#^(?:\.htaccess|[A-Za-z0-9_-]+\.php|api/(?:\.htaccess|[A-Za-z0-9_-]+\.php|firebase-public\.json)|app/(?:assets/|stickers/(?:[A-Za-z0-9_-]+/)?)?[A-Za-z0-9_.-]+|admin/(?:assets/)?[A-Za-z0-9_.-]+|update/[A-Za-z0-9_.-]+)$#D', $path)
            || str_contains($path, '..') || preg_match('#(?:^|/)(?:turn_|service[-_]|drive-oauth|local\.)#', $path)) throw new RuntimeException('invalid_target');
        $target = $this->root . '/' . $path;
        $parent = dirname($target);
        while (!is_dir($parent)) $parent = dirname($parent);
        $resolved = realpath($parent);
        if ($resolved !== $this->root && !str_starts_with($resolved . '/', $this->root . '/')) throw new RuntimeException('target_outside_root');
        if (is_link($target)) throw new RuntimeException('target_symlink');
        return $target;
    }

    private function atomic(string $path, string $bytes, int $mode): void {
        $temporary = tempnam(dirname($path), '.deploy-');
        if ($temporary === false) throw new RuntimeException('write_failed');
        try {
            if (!chmod($temporary, $mode) || file_put_contents($temporary, $bytes) !== strlen($bytes) || !rename($temporary, $path))
                throw new RuntimeException('write_failed');
        } finally { if (is_file($temporary)) unlink($temporary); }
    }
}

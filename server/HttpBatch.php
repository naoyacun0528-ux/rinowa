<?php
declare(strict_types=1);

/** 固定のサービス宛ての要求を上限付きで並列化する。URLや本文は記録しない。 */
final class HttpBatch {
    /** @param array<array-key, array{url:string, method?:string, body?:array, headers?:array}> $requests */
    public static function send(array $requests, int $parallel = 8): array {
        if ($parallel < 1 || $parallel > 16 || count($requests) > 10000) throw new InvalidArgumentException('invalid_http_batch');
        if (!$requests) return [];
        $multi = curl_multi_init();
        $keys = array_keys($requests); $next = 0; $active = []; $results = [];
        try {
            do {
                while ($next < count($keys) && count($active) < $parallel) {
                    $key = $keys[$next++]; $request = $requests[$key];
                    $handle = curl_init($request['url']);
                    $headers = $request['headers'] ?? [];
                    $options = [CURLOPT_RETURNTRANSFER=>true, CURLOPT_CONNECTTIMEOUT=>5, CURLOPT_TIMEOUT=>15,
                        CURLOPT_FOLLOWLOCATION=>false, CURLOPT_CUSTOMREQUEST=>$request['method'] ?? 'GET'];
                    if (isset($request['body'])) {
                        $headers[] = 'Content-Type: application/json';
                        $options[CURLOPT_POSTFIELDS] = json_encode($request['body'], JSON_UNESCAPED_UNICODE | JSON_THROW_ON_ERROR);
                    }
                    $options[CURLOPT_HTTPHEADER] = $headers;
                    curl_setopt_array($handle, $options);
                    curl_multi_add_handle($multi, $handle);
                    $active[spl_object_id($handle)] = [$key, $handle];
                }
                do { $status = curl_multi_exec($multi, $running); } while ($status === CURLM_CALL_MULTI_PERFORM);
                if ($status !== CURLM_OK) throw new RuntimeException('http_batch_failed');
                while ($done = curl_multi_info_read($multi)) {
                    $handle = $done['handle']; $id = spl_object_id($handle); [$key] = $active[$id];
                    $body = curl_multi_getcontent($handle);
                    $results[$key] = [$done['result'] === CURLE_OK ? (int)curl_getinfo($handle, CURLINFO_HTTP_CODE) : 0, is_string($body) ? $body : ''];
                    curl_multi_remove_handle($multi, $handle); unset($active[$id]);
                }
                if ($active && curl_multi_select($multi, 0.2) === -1) usleep(1000);
            } while ($active || $next < count($keys));
        } finally {
            foreach ($active as [, $handle]) curl_multi_remove_handle($multi, $handle);
            curl_multi_close($multi);
        }
        // 完了順でなく、要求の順序・キーを返す。
        return array_replace(array_fill_keys($keys, [0, '']), $results);
    }
}

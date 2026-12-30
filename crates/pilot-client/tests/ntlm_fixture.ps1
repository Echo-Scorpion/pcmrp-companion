# Synthetic loopback only. Uses the current Windows identity; never stores or
# prints authentication tokens, credentials or private keys.
# Requires PowerShell 7.3+ (.NET NegotiateAuthentication). No trust-store changes.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
$listener.Start(1)
@{ port=$listener.LocalEndpoint.Port } | ConvertTo-Json -Compress
$deadline = [DateTime]::UtcNow.AddSeconds(20)
$received = 0
$connections = 0
$handshakes = 0
try {
    while ($received -lt 3) {
        if ([DateTime]::UtcNow -gt $deadline) { throw 'Fixture deadline' }
        if (-not $listener.Pending()) { Start-Sleep -Milliseconds 5; continue }
        $socket = $listener.AcceptTcpClient()
        $connections++
        $stream = $socket.GetStream()
        $stream.ReadTimeout = 2000
        $stream.WriteTimeout = 2000
        $options = [Net.Security.NegotiateAuthenticationServerOptions]::new()
        $options.Package = 'NTLM'
        $options.Credential = [Net.CredentialCache]::DefaultNetworkCredentials
        $options.RequiredProtectionLevel = [Net.Security.ProtectionLevel]::None
        $authentication = [Net.Security.NegotiateAuthentication]::new($options)
        try {
            while ($received -lt 3) {
                $header = [Text.StringBuilder]::new()
                while (-not $header.ToString().EndsWith("`r`n`r`n")) {
                    $value = $stream.ReadByte()
                    if ($value -lt 0) { break }
                    [void]$header.Append([char]$value)
                    if ($header.Length -gt 8192) { throw 'Fixture header limit' }
                }
                if ($header.Length -eq 0) { break }
                if (-not $header.ToString().StartsWith('GET /policy HTTP/1.1')) { throw 'Unexpected fixture request' }
                $challenge = 'NTLM'
                if (-not $authentication.IsAuthenticated) {
                    $match = [regex]::Match($header.ToString(), '(?im)^Authorization: NTLM ([A-Za-z0-9+/=]+)\r?$')
                    if ($match.Success) {
                        $status = [Net.Security.NegotiateAuthenticationStatusCode]::GenericFailure
                        $outgoing = $authentication.GetOutgoingBlob($match.Groups[1].Value, [ref]$status)
                        if ($status -notin @('Completed','ContinueNeeded')) { throw 'Fixture authentication failed' }
                        if ($outgoing) { $challenge += ' ' + $outgoing }
                        if ($authentication.IsAuthenticated) { $handshakes++ }
                    }
                }
                if ($authentication.IsAuthenticated) {
                    $response = "HTTP/1.1 200 OK`r`nContent-Type: application/json`r`nContent-Length: 2`r`nConnection: keep-alive`r`n`r`n{}"
                    $received++
                } else {
                    $response = "HTTP/1.1 401 Unauthorized`r`nWWW-Authenticate: $challenge`r`nContent-Length: 0`r`nConnection: keep-alive`r`n`r`n"
                }
                $bytes = [Text.Encoding]::ASCII.GetBytes($response)
                $stream.Write($bytes, 0, $bytes.Length)
                $stream.Flush()
            }
        } finally {
            $authentication.Dispose()
            $stream.Dispose()
            $socket.Dispose()
        }
    }
    @{ requests=$received; connections=$connections; handshakes=$handshakes } | ConvertTo-Json -Compress
} catch {
    # Never format an exception that could include an incoming authentication blob.
    [Console]::Error.WriteLine('Synthetic authenticated loopback fixture failed.')
    exit 1
} finally {
    $listener.Stop()
}

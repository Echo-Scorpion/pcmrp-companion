function Get-EmployeeFixtureAddress {
    if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or !$env:RUNNER_TEMP) {
        throw 'A disposable hosted Windows runner is required.'
    }
    $interfaces=@(Get-NetRoute -PolicyStore ActiveStore -AddressFamily IPv4 -DestinationPrefix '0.0.0.0/0' -ErrorAction Stop |
        Sort-Object RouteMetric,InterfaceIndex | Select-Object -ExpandProperty InterfaceIndex -Unique)
    foreach ($index in $interfaces) {
        $eligible=@(Get-NetIPAddress -InterfaceIndex $index -PolicyStore ActiveStore -AddressFamily IPv4 -AddressState Preferred |
            Where-Object { !$_.SkipAsSource -and $_.IPAddress -cmatch '^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)' } |
            Sort-Object IPAddress)
        if ($eligible.Count) { return $eligible[0].IPAddress }
    }
    throw 'The acceptance VM requires an existing private IPv4 address on its own default-route adapter.'
}

# Companion profile for the shared exact-permission creation/transition owner.
# Imported after probes/policy-service/HostSecurity.ps1. No mutation on import.
function Get-CompanionAccessPlan([hashtable]$Identities) {
    $plan=Get-BaseServiceAccessPlan $Identities
    foreach ($name in @('view-worker','view-host','generations','library-worker','library-host','library','document-host','document-worker','book-checklists')) {
        $plan[$name]=@{grants=@{$Identities.app='ReadAndExecute'}; inherit=$true}
    }
    $plan['runtime/views']=@{grants=@{$Identities.app='Modify'}; inherit=$true}
    $plan['runtime/library']=@{grants=@{$Identities.app='Modify'}; inherit=$true}
    $plan['runtime/book-render']=@{grants=@{$Identities.app='Modify'}; inherit=$true}
    $plan['runtime/documents']=@{grants=@{$Identities.app='Modify'}; inherit=$true}
    # Initial source generations are administrator-staged immutable inputs.
    # Maintained publication needs a separately reviewed publisher boundary;
    # this plan grants neither runtime nor IIS access to the source reader.
    return $plan
}

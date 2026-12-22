# Sets the CORS rule Audio Gallery needs on your Backblaze B2 bucket (the web UI can't create it).
# Paste into Windows PowerShell. Your key stays on this computer and is sent only to Backblaze.
& {
  $ErrorActionPreference = 'Stop'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $id = (Read-Host 'Master keyID').Trim()
  $key = (Read-Host 'Master applicationKey').Trim()
  $bucket = (Read-Host 'Bucket name').Trim()
  Write-Host ("Got a keyID of {0} characters and a key of {1} characters." -f $id.Length, $key.Length)
  $step = 'Signing in'
  try {
    $basic = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("${id}:${key}"))
    $auth = Invoke-RestMethod -Uri 'https://api.backblazeb2.com/b2api/v3/b2_authorize_account' -Headers @{ Authorization = "Basic $basic" }
    Write-Host '1/3 Signed in.' -ForegroundColor Green
    $api = $auth.apiInfo.storageApi.apiUrl
    $h = @{ Authorization = [string]$auth.authorizationToken }
    $step = 'Finding the bucket'
    $list = Invoke-RestMethod -Method Post -Uri "$api/b2api/v3/b2_list_buckets" -Headers $h -ContentType 'application/json' `
      -Body ('{"accountId":"' + $auth.accountId + '","bucketName":"' + $bucket + '"}')
    if (-not $list.buckets) { Write-Host "No bucket named '$bucket' was found in this account." -ForegroundColor Red; return }
    Write-Host '2/3 Found the bucket.' -ForegroundColor Green
    $step = 'Saving the CORS rule'
    $body = '{"accountId":"' + $auth.accountId + '","bucketId":"' + $list.buckets[0].bucketId + '","corsRules":[{"corsRuleName":"audioGallery",' +
      '"allowedOrigins":["https://r4n-wav.github.io"],"allowedOperations":["s3_get","s3_head","s3_put","s3_post","s3_delete"],' +
      '"allowedHeaders":["*"],"exposeHeaders":["ETag"],"maxAgeSeconds":3600}]}'
    Invoke-RestMethod -Method Post -Uri "$api/b2api/v3/b2_update_bucket" -Headers $h -ContentType 'application/json' -Body $body | Out-Null
    Write-Host '3/3 CORS rule saved.' -ForegroundColor Green
    Write-Host ''
    Write-Host 'Done. Use these in the gallery:' -ForegroundColor Green
    Write-Host ('  S3 endpoint:  ' + ($auth.apiInfo.storageApi.s3ApiUrl -replace '^https://', ''))
    Write-Host ('  Bucket name:  ' + $list.buckets[0].bucketName)
  } catch {
    Write-Host ("Failed while: $step") -ForegroundColor Red
    Write-Host ('Backblaze said: ' + $_.ErrorDetails.Message) -ForegroundColor Red
  }
}

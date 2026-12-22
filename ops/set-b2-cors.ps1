# Sets the CORS rule Audio Gallery needs on your Backblaze B2 bucket (the web UI can't create it).
# Paste into Windows PowerShell. Your key stays on this computer and is sent only to Backblaze.
& {
  $ErrorActionPreference = 'Stop'
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
  $id = (Read-Host 'Master keyID').Trim()
  $secure = Read-Host 'Master applicationKey' -AsSecureString
  $key = [Runtime.InteropServices.Marshal]::PtrToStringAuto([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)).Trim()
  $bucket = (Read-Host 'Bucket name').Trim()
  try {
    $basic = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes("${id}:${key}"))
    $auth = Invoke-RestMethod -Uri 'https://api.backblazeb2.com/b2api/v3/b2_authorize_account' -Headers @{ Authorization = "Basic $basic" }
    $api = $auth.apiInfo.storageApi.apiUrl
    $h = @{ Authorization = $auth.authorizationToken }
    $list = Invoke-RestMethod -Method Post -Uri "$api/b2api/v3/b2_list_buckets" -Headers $h -ContentType 'application/json' `
      -Body ('{"accountId":"' + $auth.accountId + '","bucketName":"' + $bucket + '"}')
    if (-not $list.buckets) { Write-Host "No bucket named '$bucket' was found in this account." -ForegroundColor Red; return }
    $body = '{"accountId":"' + $auth.accountId + '","bucketId":"' + $list.buckets[0].bucketId + '","corsRules":[{"corsRuleName":"audioGallery",' +
      '"allowedOrigins":["https://r4n-wav.github.io"],"allowedOperations":["s3_get","s3_head","s3_put","s3_post","s3_delete"],' +
      '"allowedHeaders":["*"],"exposeHeaders":["ETag"],"maxAgeSeconds":3600}]}'
    Invoke-RestMethod -Method Post -Uri "$api/b2api/v3/b2_update_bucket" -Headers $h -ContentType 'application/json' -Body $body | Out-Null
    Write-Host ''
    Write-Host 'Done. Use these in the gallery:' -ForegroundColor Green
    Write-Host ('  S3 endpoint:  ' + ($auth.apiInfo.storageApi.s3ApiUrl -replace '^https://', ''))
    Write-Host ('  Bucket name:  ' + $list.buckets[0].bucketName)
  } catch {
    Write-Host ('Backblaze said: ' + $_.ErrorDetails.Message + ' ' + $_.Exception.Message) -ForegroundColor Red
  }
}

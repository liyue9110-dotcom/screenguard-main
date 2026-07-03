@echo off
setlocal
set "SCRIPT_DIR=%~dp0"
set "PROJ_DIR=%SCRIPT_DIR%packages\server-app\native\wgc-capture"

echo ===============================================
echo  Building WGC Capture Helper (.NET 8)
echo ===============================================
echo.

where dotnet >nul 2>nul
if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] dotnet CLI not found. Please install .NET 8 SDK first:
    echo         https://dotnet.microsoft.com/download/dotnet/8.0
    exit /b 1
)

echo Using dotnet:
dotnet --version
echo.

pushd "%PROJ_DIR%"
if not exist "WgcCapture.csproj" (
    echo [ERROR] WgcCapture.csproj not found at %PROJ_DIR%
    popd
    exit /b 1
)

echo Restoring packages...
dotnet restore
if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] dotnet restore failed
    popd
    exit /b 1
)

echo.
echo Publishing (Release, win-x64)...
dotnet publish -c Release -r win-x64 --self-contained false
if %ERRORLEVEL% NEQ 0 (
    echo [ERROR] dotnet publish failed
    popd
    exit /b 1
)

popd

set "EXE_PATH=%PROJ_DIR%\bin\Release\net8.0\win-x64\publish\wgc-capture.exe"
if exist "%EXE_PATH%" (
    echo.
    echo ===============================================
    echo  Build succeeded!
    echo  Output: %EXE_PATH%
    echo ===============================================
) else (
    echo.
    echo [WARN] Publish reported success but exe not found at expected path.
    echo        Please check the bin\Release\ folder manually.
)

endlocal

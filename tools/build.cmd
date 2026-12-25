@echo off
rem Compiles the app window, the test window and the test server. Needs nothing beyond Windows itself.
chcp 65001 >nul
cd /d "%~dp0.."
set CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe -nologo -utf8output -codepage:65001 -platform:x64 -optimize -r:bin\Microsoft.Web.WebView2.Core.dll -r:bin\Microsoft.Web.WebView2.WinForms.dll -win32manifest:host\app.manifest
if not exist host\icon.ico %CSC% -target:exe -out:tools\icon.exe tools\icon.cs && tools\icon.exe host\icon.ico && del tools\icon.exe
%CSC% -target:winexe -out:Двойник.exe -win32icon:host\icon.ico host\Program.cs host\Browser.cs
%CSC% -target:winexe -out:tools\shot.exe -r:System.Web.Extensions.dll tools\shot.cs host\Browser.cs
%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe -nologo -utf8output -codepage:65001 -optimize -target:exe -out:tools\serve.exe tools\serve.cs

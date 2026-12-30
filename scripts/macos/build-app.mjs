if (process.platform !== 'darwin') throw Error('Mac용 배포 앱은 macOS에서 빌드하세요.');
await import('../build-desktop.mjs');

# 크롬북·태블릿 수업 제어 & 실시간 판서·감시 앱

교사 기기(PC·태블릿)에서 학생 크롬북·태블릿의 사용 시간을 제어·잠금하고, **PDF · PPT(X) · HWP(X) · 이미지** 수업 자료를 자르지 않고 그대로 열어 양방향 터치펜 판서와 실시간 화면 감시를 할 수 있는 웹 앱 + 크롬 확장 프로그램입니다.

## 주요 기능
- **사용 시간 제어 & 잠금**: 5초 / 10초 / 30초 / 1분 단위 시간 증감, 시작·일시정지, 전체/개별 즉시 잠금, 교사 전용 PIN 종료 (기본 PIN: `1234`, 환경변수 `TEACHER_PIN`으로 변경 가능)
- **PDF / PPT / HWP 문서 직접 공유**:
  - **PDF**: 앱 내장 `pdf.js` + 한글 CMap으로 한글 임베디드 폰트(CID) PDF도 100% 원본 렌더링
  - **PPT / PPTX / HWP / HWPX**: 서버(LibreOffice + 한글 폰트)가 자동으로 PDF로 변환해 페이지별로 학생 화면에 실시간 공유
- **자료 위 양방향 터치펜 판서 & 필기 공유**: 교사 판서 실시간 동기화, 학생 터치펜 손글씨 제출, 특정 학생 필기를 전체 화면에 공유
- **다중 크롬북·태블릿 실시간 화면 감시**: 접속한 모든 학생 화면 썸네일 실시간 중계, 클릭 시 확대 감시, 개별 잠금
- **학생 크롬북 자동 실행 크롬 확장 프로그램** (`chrome-extension/`): 크롬 실행 시 수업 화면 자동 오픈 + 잠금 시 모든 탭 입력 차단

## 1. GitHub + Render 무료 배포 방법 (도메인 구매 불필요)
1. 이 저장소를 본인 GitHub 계정에 푸시합니다.
2. [Render](https://render.com)에 GitHub 계정으로 로그인 → **New +** → **Blueprint** 선택 → 이 저장소 연결
3. `render.yaml`을 자동 인식해 Docker(Node + LibreOffice + 한글 폰트)로 빌드되며, 몇 분 뒤 무료 `https://<앱이름>.onrender.com` 주소가 발급됩니다.
   - 교사 화면: `https://<앱이름>.onrender.com/teacher`
   - 학생 화면: `https://<앱이름>.onrender.com/student?room=4829`
4. *(선택)* 보유하신 커스텀 도메인이 있다면 Render 대시보드 → **Settings → Custom Domains**에서 연결할 수 있습니다.

## 2. 학생 크롬북 확장 프로그램 설치 (`chrome-extension/`)
1. 학생 크롬북에서 `chrome://extensions` 열기 → 우측 상단 **개발자 모드** 켜기
2. **압축해제된 확장 프로그램을 로드합니다** 클릭 → `chrome-extension` 폴더 선택
3. 확장 프로그램 **세부정보 → 확장 프로그램 옵션**에서 배포된 서버 주소(`https://<앱이름>.onrender.com`)와 수업 코드, 교사 PIN(`1234`) 입력 후 저장
4. *(학교 관리 크롬북)* Google 관리 콘솔(Admin Console)에서 확장 프로그램 강제 설치 및 `chrome://extensions` 차단 정책을 적용하면 학생이 임의로 삭제·종료할 수 없습니다.

## 3. 로컬(PC)에서 직접 실행하기
```bash
npm install
npm start
```
브라우저에서 `http://localhost:3000`으로 접속합니다.

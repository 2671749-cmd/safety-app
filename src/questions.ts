export const dimensions = [
  ['리더십과 안전 우선순위', '4·7장',
    '일정이 촉박해도 관리자는 안전 조치에 필요한 시간을 확보해 준다.',
    '관리자는 안전 개선에 필요한 자원을 배정한다.',
    '관리자는 현장에서 안전 조치가 실행되는지 직접 확인한다.'],
  ['실제 업무 관행', '1·2장',
    '안전 절차를 적용하기 어려울 때 그 이유를 공개적으로 논의한다.',
    '안전 절차의 예외가 반복되면 그 원인을 검토한다.',
    '업무 인수인계 때 아직 해결되지 않은 위험을 확인한다.'],
  ['소통과 부서 간 협업', '2·3장',
    '발견된 위험이 영향을 받는 다른 부서에 제때 공유된다.',
    '부서 간 안전 문제를 상의할 연락 창구가 명확하다.',
    '안전 조치를 다른 부서에 넘길 때 후속 담당자를 확인한다.'],
  ['위험 제기와 보고 신뢰', '2·7·8장',
    '불이익을 걱정하지 않고 아차사고를 보고할 수 있다.',
    '아차사고 보고 경로를 쉽게 찾을 수 있다.',
    '보고한 사람에게 처리 결과가 전달된다.'],
  ['직원 참여와 개선 주도권', '6·8장',
    '안전 절차를 바꾸기 전에 해당 업무를 수행하는 직원의 의견을 듣는다.',
    '직원은 안전 개선 활동에 직접 참여할 기회를 얻는다.',
    '안전 개선을 제안하면 반영 여부를 안내받는다.'],
  ['안전관리 절차의 실행', '5·6장',
    '위험요인에 대한 개선조치에는 완료 기한이 정해진다.',
    '위험요인에 대한 개선조치에는 담당자가 지정된다.',
    '개선조치 완료 후 위험이 줄었는지 확인한다.'],
  ['위험 인식과 판단', '1·9·10장',
    '익숙한 업무라도 조건이 달라지면 작업 전에 위험을 다시 확인한다.',
    '안전이 불확실할 때 질문할 수 있다.',
    '안전 조치를 적용한 뒤에도 남아 있는 위험을 검토한다.'],
  ['조직 학습과 성과 확인', '6·7장',
    '사고나 아차사고에서 얻은 교훈이 관련 업무 절차에 반영된다.',
    '안전 문제를 검토할 때 유사 사례를 함께 살펴본다.',
    '개선조치 기한 준수율 등 예방 활동 지표를 정기적으로 검토한다.'],
].map(([name, source, ...questions]) => ({ name, source, questions }));

export const version = '1.0';
export type Answer = number | null;
export type Dimension = (typeof dimensions)[number];

export function aggregate(responses: Answer[][], survey: Dimension[] = dimensions) {
  return survey.map(({name, source, questions}, area) => {
    const rows = responses.map(row => row.slice(area * 3, area * 3 + 3));
    const means = rows.flatMap(row => {
      const values = row.filter((value): value is number => value !== null);
      return values.length >= 2 ? [values.reduce((sum, v) => sum + v, 0) / values.length] : [];
    });
    if (means.length < 10) return { name, source, score: null, count: null, items: [] };
    const score = Math.round((means.reduce((sum, value) => sum + value, 0) / means.length - 1) * 250) / 10;
    const items = questions.map((question, i) => {
      const values = rows.map(row => row[i]);
      const valid = values.filter(v => v !== null).length;
      return { question, distribution: valid >= 10 ? [1, 2, 3, 4, 5, null].map(v => values.filter(value => value === v).length) : null };
    });
    return {name, source, score, count: means.length, items};
  });
}

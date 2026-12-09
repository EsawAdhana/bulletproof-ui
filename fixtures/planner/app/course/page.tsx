import { Button } from '@/components/ui/button';
import { Stat } from '@/components/stat';
import { Tabs } from '@/components/tabs';
import { CS161 as course } from '@/lib/courses';

export default function Course() {
  return (
    <div>
      <div id="overview">
        <p className="text-xs font-medium uppercase tracking-wide text-muted">{course.code}</p>
        <h1 className="mt-1 text-2xl font-semibold">{course.title}</h1>
        <p className="mt-2 text-sm text-muted">{course.description}</p>
        <p className="mt-3 text-sm">Grading: problem sets 40%, midterm 25%, final 35%.</p>
      </div>
      <dl className="mt-6 flex divide-x divide-muted/20 rounded-lg border border-muted/20 text-sm">
        <div className="flex-1 px-4 py-3">
          <dt className="text-muted">Units</dt>
          <dd className="mt-0.5 font-medium">{course.units}</dd>
        </div>
        <div className="flex-1 px-4 py-3">
          <dt className="text-muted">Grading</dt>
          <dd className="mt-0.5 font-medium">{course.grading}</dd>
        </div>
        <div className="flex-1 px-4 py-3">
          <dt className="text-muted">GER</dt>
          <dd className="mt-0.5 font-medium">{course.ger}</dd>
        </div>
      </dl>
      <div className="mt-4 grid grid-cols-3 gap-4">
        <Stat label="Rating" value={course.rating.toFixed(1)} />
        <Stat label="Enrolled" value={String(course.enrolled)} />
        <Stat label="Sections" value={String(course.sections.length)} />
      </div>
      <Tabs items={['Overview', 'Sections', 'Reviews']} active="Overview" />
      <h2 id="sections" className="mt-6 text-lg font-semibold">Sections</h2>
      <div className="mt-3 overflow-hidden rounded-lg border border-muted/20">
        <table className="w-full text-left text-sm">
          <thead className="bg-muted/10 text-muted">
            <tr>
              <th className="px-2 py-2 font-medium">Section</th>
              <th className="px-2 py-2 font-medium">Days</th>
              <th className="px-2 py-2 font-medium">Time</th>
              <th className="px-2 py-2 font-medium">Room</th>
            </tr>
          </thead>
          <tbody>
            {course.sections.map((s) => (
              <tr key={s.name} className="border-t border-muted/20">
                <td className="px-2 py-2">{s.name}</td>
                <td className="px-2 py-2">{s.days}</td>
                <td className="px-2 py-2">{s.time}</td>
                <td className="px-2 py-2">{s.room}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h2 id="reviews" className="mt-8 text-lg font-semibold">Reviews</h2>
      <ul className="mt-3 space-y-3">
        {course.reviews.map((r) => (
          <li key={r.date} className="rounded-lg border border-muted/20 p-4">
            <p className="text-xs text-muted">
              {r.quarter} · {r.rating} of 5
            </p>
            <p className="mt-1 text-xs text-muted">{r.text}</p>
          </li>
        ))}
      </ul>
      <Button className="mt-8">Add to plan</Button>
    </div>
  );
}

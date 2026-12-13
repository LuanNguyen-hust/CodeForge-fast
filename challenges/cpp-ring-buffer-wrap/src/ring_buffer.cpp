#include "telemetry/ring_buffer.hpp"

#include <stdexcept>

namespace telemetry {

RingBuffer::RingBuffer(std::size_t capacity)
    : buffer_(capacity), capacity_(capacity), head_(0), tail_(0) {
    if (capacity == 0) {
        throw std::invalid_argument("RingBuffer capacity must be greater than zero");
    }
}

bool RingBuffer::try_push(const TelemetrySample& sample) {
    if (full()) {
        return false;
    }
    buffer_[tail_] = sample;
    tail_ = (tail_ + 1) % capacity_;
    return true;
}

std::optional<TelemetrySample> RingBuffer::try_pop() {
    if (empty()) {
        return std::nullopt;
    }
    TelemetrySample sample = buffer_[head_];
    head_ = (head_ + 1) % capacity_;
    return sample;
}

std::size_t RingBuffer::size() const noexcept {
    if (tail_ >= head_) {
        return tail_ - head_;
    }
    return capacity_ - head_ + tail_;
}

std::size_t RingBuffer::capacity() const noexcept {
    return capacity_;
}

bool RingBuffer::empty() const noexcept {
    return head_ == tail_;
}

bool RingBuffer::full() const noexcept {
    return size() == capacity_;
}

void RingBuffer::clear() noexcept {
    head_ = 0;
    tail_ = 0;
}

}  // namespace telemetry
